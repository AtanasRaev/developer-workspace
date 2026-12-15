BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "InvoicePaymentRecordId" (
    "id" uuid PRIMARY KEY
);

CREATE TABLE "InvoicePayment" (
    "id" uuid PRIMARY KEY,
    "workspaceId" uuid NOT NULL,
    "invoiceId" uuid NOT NULL,
    "requestId" uuid NOT NULL,
    "amount" numeric NOT NULL,
    "paymentDate" date NOT NULL,
    "recordedAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT "InvoicePayment_scoped_id_key" UNIQUE ("workspaceId", "invoiceId", "id"),
    CONSTRAINT "InvoicePayment_request_key" UNIQUE ("workspaceId", "invoiceId", "requestId"),
    -- z.uuid() accepts RFC UUIDs with versions 1 to 8, the Nil UUID, and the Max UUID.
    CONSTRAINT "InvoicePayment_id_check" CHECK (
        "id"::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR "id" IN ('00000000-0000-0000-0000-000000000000', 'ffffffff-ffff-ffff-ffff-ffffffffffff')
    ),
    CONSTRAINT "InvoicePayment_requestId_check" CHECK (
        "requestId"::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR "requestId" IN ('00000000-0000-0000-0000-000000000000', 'ffffffff-ffff-ffff-ffff-ffffffffffff')
    ),
    CONSTRAINT "InvoicePayment_amount_check" CHECK ("amount" > 0 AND "amount" < 'Infinity'::numeric),
    CONSTRAINT "InvoicePayment_paymentDate_check" CHECK ("paymentDate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
    CONSTRAINT "InvoicePayment_workspaceId_invoiceId_fkey" FOREIGN KEY ("workspaceId", "invoiceId")
        REFERENCES "Invoice" ("workspaceId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE TABLE "InvoicePaymentReversal" (
    "id" uuid PRIMARY KEY,
    "workspaceId" uuid NOT NULL,
    "invoiceId" uuid NOT NULL,
    "paymentId" uuid NOT NULL,
    "recordedAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT "InvoicePaymentReversal_payment_key" UNIQUE ("workspaceId", "invoiceId", "paymentId"),
    CONSTRAINT "InvoicePaymentReversal_id_check" CHECK (
        "id"::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        OR "id" IN ('00000000-0000-0000-0000-000000000000', 'ffffffff-ffff-ffff-ffff-ffffffffffff')
    ),
    CONSTRAINT "InvoicePaymentReversal_payment_fkey" FOREIGN KEY ("workspaceId", "invoiceId", "paymentId")
        REFERENCES "InvoicePayment" ("workspaceId", "invoiceId", "id") ON DELETE RESTRICT ON UPDATE NO ACTION
);

CREATE OR REPLACE FUNCTION guard_invoice_state() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW."number" IS NULL THEN
            RETURN NEW;
        END IF;
    ELSIF TG_OP = 'DELETE' THEN
        IF OLD."number" IS NULL OR NOT EXISTS (
            SELECT 1 FROM "Workspace" WHERE "id" = OLD."workspaceId"
        ) THEN
            RETURN OLD;
        END IF;
    ELSIF NEW IS NOT DISTINCT FROM OLD THEN
        -- Line and payment inserts write a new invoice row version with the same values.
        RETURN NEW;
    ELSIF OLD."number" IS NULL THEN
        -- UPDATE locks the parent row before this trigger checks the lines.
        IF NEW."number" IS NOT NULL
            AND (to_jsonb(NEW) - '{number,finalizedAt}'::text[]) = (to_jsonb(OLD) - '{number,finalizedAt}'::text[])
            AND (
            SELECT count(*) BETWEEN 1 AND 100 AND sum("amount") = NEW."total"
                AND (NEW."currency" NOT IN ('JPY', 'KRW') OR bool_and("amount" = trunc("amount")))
            FROM "InvoiceLine"
            WHERE "workspaceId" = OLD."workspaceId" AND "invoiceId" = OLD."id"
        ) THEN
            RETURN NEW;
        END IF;
    END IF;
    RAISE check_violation USING
        MESSAGE = 'The invoice state change is invalid.',
        CONSTRAINT = 'Invoice_state_guard';
END;
$$;

CREATE FUNCTION guard_invoice_payment() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
    invoice_currency "ProjectCurrency";
    invoice_total numeric;
    invoice_finalized_at timestamptz;
    net_paid numeric;
BEGIN
    -- Lock the invoice and write a new row version. A repeatable-read transaction
    -- with an earlier snapshot must retry before it can check the payments.
    UPDATE "Invoice" SET "finalizedAt" = "finalizedAt"
    WHERE "workspaceId" = NEW."workspaceId" AND "id" = NEW."invoiceId"
    RETURNING "currency", "total", "finalizedAt" INTO invoice_currency, invoice_total, invoice_finalized_at;
    IF NOT FOUND OR invoice_finalized_at IS NULL THEN
        RAISE check_violation USING
            MESSAGE = 'Payments and reversals require a finalized invoice.',
            CONSTRAINT = 'InvoicePayment_finalized_invoice_guard';
    END IF;

    NEW."recordedAt" := statement_timestamp();
    IF TG_TABLE_NAME = 'InvoicePaymentReversal' THEN
        -- The foreign key and unique constraint permit one reversal of an existing payment.
        RETURN NEW;
    END IF;

    IF scale(NEW."amount") > (CASE WHEN invoice_currency IN ('JPY', 'KRW') THEN 0 ELSE 2 END) THEN
        RAISE check_violation USING
            MESSAGE = 'The payment amount exceeds the currency precision.',
            CONSTRAINT = 'InvoicePayment_scale_guard';
    END IF;

    -- Include earlier rows from this statement. Add the new amount before the row can be reversed.
    SELECT coalesce(sum(p."amount"), 0) INTO net_paid
    FROM "InvoicePayment" p
    WHERE p."workspaceId" = NEW."workspaceId" AND p."invoiceId" = NEW."invoiceId"
        AND NOT EXISTS (
            SELECT 1 FROM "InvoicePaymentReversal" r
            WHERE r."workspaceId" = p."workspaceId" AND r."invoiceId" = p."invoiceId"
                AND r."paymentId" = p."id"
        );
    IF net_paid + NEW."amount" > invoice_total THEN
        RAISE check_violation USING
            MESSAGE = 'The payment exceeds the outstanding invoice balance.',
            CONSTRAINT = 'InvoicePayment_balance_guard';
    END IF;
    RETURN NEW;
END;
$$;

CREATE FUNCTION assign_invoice_payment_record_id() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path FROM CURRENT AS $$
BEGIN
    -- One primary key reserves IDs for both record types in all workspaces.
    INSERT INTO "InvoicePaymentRecordId" ("id") VALUES (gen_random_uuid())
    RETURNING "id" INTO NEW."id";
    RETURN NEW;
END;
$$;

CREATE TRIGGER "InvoicePayment_guard"
BEFORE INSERT ON "InvoicePayment"
FOR EACH ROW EXECUTE FUNCTION guard_invoice_payment();

CREATE TRIGGER "InvoicePaymentReversal_guard"
BEFORE INSERT ON "InvoicePaymentReversal"
FOR EACH ROW EXECUTE FUNCTION guard_invoice_payment();

CREATE TRIGGER "InvoicePayment_id_guard"
BEFORE INSERT ON "InvoicePayment"
FOR EACH ROW EXECUTE FUNCTION assign_invoice_payment_record_id();

CREATE TRIGGER "InvoicePaymentReversal_id_guard"
BEFORE INSERT ON "InvoicePaymentReversal"
FOR EACH ROW EXECUTE FUNCTION assign_invoice_payment_record_id();

REVOKE ALL ON "InvoicePayment", "InvoicePaymentReversal", "InvoicePaymentRecordId" FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_invoice_payment(), assign_invoice_payment_record_id() FROM PUBLIC;

DO $access$
DECLARE
    entry record;
    target_schema name := current_schema();
BEGIN
    EXECUTE format('ALTER FUNCTION guard_invoice_state() SET search_path = pg_catalog, %I, pg_temp', target_schema);
    EXECUTE format('ALTER FUNCTION guard_invoice_payment() SET search_path = pg_catalog, %I, pg_temp', target_schema);
    EXECUTE format('ALTER FUNCTION assign_invoice_payment_record_id() SET search_path = pg_catalog, %I, pg_temp', target_schema);

    FOR entry IN
        SELECT DISTINCT 'TABLE' AS kind, format('%I', c.relname) AS target, a.grantee
        FROM pg_class c
        CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        WHERE c.oid IN ('"InvoicePayment"'::regclass, '"InvoicePaymentReversal"'::regclass, '"InvoicePaymentRecordId"'::regclass)
            AND a.grantee <> c.relowner AND a.grantee <> 0
        UNION
        SELECT DISTINCT 'FUNCTION', format('%I()', p.proname), a.grantee
        FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE p.oid IN ('guard_invoice_payment()'::regprocedure, 'assign_invoice_payment_record_id()'::regprocedure)
            AND a.grantee <> p.proowner AND a.grantee <> 0
    LOOP
        EXECUTE format('REVOKE ALL ON %s %s FROM %I', entry.kind, entry.target, pg_get_userbyid(entry.grantee));
    END LOOP;

    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT, INSERT ON "InvoicePayment", "InvoicePaymentReversal" TO devws_app_runtime;
    END IF;
END;
$access$;

COMMIT;
