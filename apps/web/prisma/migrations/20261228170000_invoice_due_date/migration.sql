BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "Invoice"
    ADD COLUMN "dueDate" DATE,
    ADD CONSTRAINT "Invoice_dueDate_check" CHECK (
        "dueDate" >= ("finalizedAt" AT TIME ZONE 'UTC')::date - 1
    ) NOT VALID;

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
        IF OLD."finalizedAt" IS NULL AND NEW."number" IS NULL AND NEW."finalizedAt" IS NULL
            AND (to_jsonb(NEW) - 'dueDate') = (to_jsonb(OLD) - 'dueDate') THEN
            RETURN NEW;
        END IF;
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

DO $access$
BEGIN
    EXECUTE format('ALTER FUNCTION guard_invoice_state() SET search_path = pg_catalog, %I, pg_temp', current_schema());
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT UPDATE ("dueDate") ON "Invoice" TO devws_app_runtime;
    END IF;
END;
$access$;

COMMIT;

-- Release the exclusive lock before scanning existing invoices.
BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE "Invoice" VALIDATE CONSTRAINT "Invoice_dueDate_check";
COMMIT;
