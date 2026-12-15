BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "Invoice" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "clientId" UUID NOT NULL,
    "projectName" VARCHAR(200) NOT NULL,
    "clientName" VARCHAR(200) NOT NULL,
    "currency" "ProjectCurrency" NOT NULL,
    "total" DECIMAL(30, 2) NOT NULL,
    "number" BIGINT,
    "finalizedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Invoice_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "Invoice_workspaceId_fkey" FOREIGN KEY ("workspaceId")
        REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE NO ACTION,
    CONSTRAINT "Invoice_project_fkey" FOREIGN KEY ("workspaceId", "projectId")
        REFERENCES "Project"("workspaceId", "id") ON DELETE NO ACTION ON UPDATE NO ACTION,
    CONSTRAINT "Invoice_state_check" CHECK (
        ("number" IS NULL) = ("finalizedAt" IS NULL) AND ("number" IS NULL OR "number" > 0)
    ),
    CONSTRAINT "Invoice_total_check" CHECK (
        "total" >= 0 AND "total" <> 'NaN'::numeric
        AND ("currency" NOT IN ('JPY', 'KRW') OR "total" = trunc("total"))
    )
);

CREATE UNIQUE INDEX "Invoice_workspaceId_id_key" ON "Invoice"("workspaceId", "id");
CREATE UNIQUE INDEX "Invoice_workspaceId_number_key" ON "Invoice"("workspaceId", "number");
CREATE INDEX "Invoice_workspaceId_projectId_id_idx" ON "Invoice"("workspaceId", "projectId", "id");

-- A line also claims the source identity. The claim outlives correction or deletion of the source.
CREATE TABLE "InvoiceLine" (
    "workspaceId" UUID NOT NULL,
    "sourceEntryId" UUID NOT NULL,
    "invoiceId" UUID NOT NULL,
    "sourceRevision" INTEGER NOT NULL,
    "startsAt" TIMESTAMPTZ(3) NOT NULL,
    "endsAt" TIMESTAMPTZ(3) NOT NULL,
    "durationSeconds" BIGINT NOT NULL,
    "amount" DECIMAL(30, 2) NOT NULL,

    CONSTRAINT "InvoiceLine_pkey" PRIMARY KEY ("workspaceId", "sourceEntryId"),
    CONSTRAINT "InvoiceLine_invoice_fkey" FOREIGN KEY ("workspaceId", "invoiceId")
        REFERENCES "Invoice"("workspaceId", "id") ON DELETE CASCADE ON UPDATE NO ACTION,
    CONSTRAINT "InvoiceLine_snapshot_check" CHECK (
        "durationSeconds" > 0 AND "durationSeconds" = extract(epoch FROM "endsAt" - "startsAt")
        AND "sourceRevision" >= 0 AND "amount" >= 0 AND "amount" <> 'NaN'::numeric
    )
);

CREATE INDEX "InvoiceLine_workspaceId_invoiceId_idx" ON "InvoiceLine"("workspaceId", "invoiceId");

CREATE FUNCTION guard_invoice_state() RETURNS trigger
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
    ELSIF OLD."number" IS NULL THEN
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

CREATE TRIGGER "Invoice_state_guard"
BEFORE INSERT OR UPDATE OR DELETE ON "Invoice"
FOR EACH ROW EXECUTE FUNCTION guard_invoice_state();

CREATE FUNCTION guard_invoice_line() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
    invoice_number BIGINT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        SELECT "number" INTO invoice_number FROM "Invoice"
        WHERE "workspaceId" = NEW."workspaceId" AND "id" = NEW."invoiceId"
        FOR SHARE;
        IF FOUND AND invoice_number IS NULL THEN
            RETURN NEW;
        END IF;
    ELSIF TG_OP = 'DELETE' THEN
        SELECT "number" INTO invoice_number FROM "Invoice"
        WHERE "workspaceId" = OLD."workspaceId" AND "id" = OLD."invoiceId"
        FOR SHARE;
        -- A draft deletion cascades after its parent row has been removed.
        IF NOT FOUND THEN
            RETURN OLD;
        END IF;
    END IF;
    RAISE check_violation USING
        MESSAGE = 'Invoice lines can only be saved to a draft or removed with the draft.',
        CONSTRAINT = 'InvoiceLine_snapshot_guard';
END;
$$;

CREATE TRIGGER "InvoiceLine_snapshot_guard"
BEFORE INSERT OR UPDATE OR DELETE ON "InvoiceLine"
FOR EACH ROW EXECUTE FUNCTION guard_invoice_line();

REVOKE ALL ON "Invoice", "InvoiceLine" FROM PUBLIC;
REVOKE ALL ON FUNCTION guard_invoice_state(), guard_invoice_line() FROM PUBLIC;

DO $access$
DECLARE
    entry record;
    target_schema name := current_schema();
BEGIN
    EXECUTE format('ALTER FUNCTION guard_invoice_state() SET search_path = pg_catalog, %I, pg_temp', target_schema);
    EXECUTE format('ALTER FUNCTION guard_invoice_line() SET search_path = pg_catalog, %I, pg_temp', target_schema);

    FOR entry IN
        SELECT DISTINCT 'TABLE' AS kind, format('%I', c.relname) AS target, a.grantee
        FROM pg_class c
        CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        WHERE c.oid IN ('"Invoice"'::regclass, '"InvoiceLine"'::regclass)
            AND a.grantee <> c.relowner AND a.grantee <> 0
        UNION
        SELECT DISTINCT 'FUNCTION', format('%I()', p.proname), a.grantee
        FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE p.oid IN ('guard_invoice_state()'::regprocedure, 'guard_invoice_line()'::regprocedure)
            AND a.grantee <> p.proowner AND a.grantee <> 0
    LOOP
        EXECUTE format('REVOKE ALL ON %s %s FROM %I', entry.kind, entry.target, pg_get_userbyid(entry.grantee));
    END LOOP;
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT, INSERT, DELETE ON "Invoice" TO devws_app_runtime;
        GRANT UPDATE ("number", "finalizedAt") ON "Invoice" TO devws_app_runtime;
        GRANT SELECT, INSERT ON "InvoiceLine" TO devws_app_runtime;
    END IF;
END;
$access$;

COMMIT;
