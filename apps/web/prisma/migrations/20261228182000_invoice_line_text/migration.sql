BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "InvoiceLine"
    ADD COLUMN "text" TEXT,
    ADD CONSTRAINT "InvoiceLine_text_check" CHECK (
        "text" = btrim("text", U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\202F\205F\3000\FEFF')
        AND "text" COLLATE "C" !~ U&'[\0001-\001F\007F-\009F\2028\2029]'
        AND char_length("text") BETWEEN 1 AND 200
    ) NOT VALID;

CREATE OR REPLACE FUNCTION guard_invoice_line() RETURNS trigger
LANGUAGE plpgsql SET search_path FROM CURRENT AS $$
DECLARE
    invoice_currency "ProjectCurrency";
    amount_pattern TEXT;
BEGIN
    IF TG_OP = 'INSERT' THEN
        -- A lock alone cannot make a repeatable read see newly committed lines.
        -- Write a new parent row version so an older snapshot cannot finalize it.
        UPDATE "Invoice" SET "number" = NULL
        WHERE "workspaceId" = NEW."workspaceId" AND "id" = NEW."invoiceId" AND "number" IS NULL
        RETURNING "currency" INTO invoice_currency;
        IF FOUND THEN
            amount_pattern := CASE WHEN invoice_currency IN ('JPY', 'KRW')
                THEN '^[0-9]{1,28}$' ELSE '^[0-9]{1,28}[.][0-9]{2}$' END;
            IF jsonb_typeof(NEW."rateBreakdown") = 'array' THEN
                IF (
                    SELECT bool_and(valid)
                        AND sum(CASE WHEN valid THEN (segment->>'billableSeconds')::numeric END) = NEW."durationSeconds"
                        AND sum(CASE WHEN valid THEN (segment->>'amount')::numeric END) = NEW."amount"
                    FROM (
                        SELECT segment, (
                            jsonb_typeof(segment->'hourlyRate') = 'string'
                            AND segment->>'hourlyRate' ~ '^(0|[1-9][0-9]{0,14})[.][0-9]{4}$'
                            AND jsonb_typeof(segment->'billableSeconds') = 'number'
                            AND segment->>'billableSeconds' ~ '^[1-9][0-9]{0,15}$'
                            AND jsonb_typeof(segment->'amount') = 'string'
                            AND segment->>'amount' ~ amount_pattern
                        ) IS TRUE AS valid
                        FROM jsonb_array_elements(NEW."rateBreakdown") AS segments(segment)
                    ) breakdown
                ) THEN
                    RETURN NEW;
                END IF;
            END IF;
            RAISE check_violation USING
                MESSAGE = 'The rate breakdown must match the invoice line duration and amount.',
                CONSTRAINT = 'InvoiceLine_rate_breakdown_check';
        END IF;
    ELSIF TG_OP = 'UPDATE' THEN
        IF (to_jsonb(NEW) - 'text') = (to_jsonb(OLD) - 'text') THEN
            -- Invalidate older snapshots of the draft, as for INSERT.
            UPDATE "Invoice" SET "number" = NULL
            WHERE "workspaceId" = OLD."workspaceId" AND "id" = OLD."invoiceId" AND "number" IS NULL;
            IF FOUND THEN
                RETURN NEW;
            END IF;
        END IF;
    ELSIF TG_OP = 'DELETE' THEN
        PERFORM 1 FROM "Invoice"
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

DO $access$
BEGIN
    EXECUTE format('ALTER FUNCTION guard_invoice_line() SET search_path = pg_catalog, %I, pg_temp', current_schema());
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT UPDATE ("text") ON "InvoiceLine" TO devws_app_runtime;
    END IF;
END;
$access$;

COMMIT;
