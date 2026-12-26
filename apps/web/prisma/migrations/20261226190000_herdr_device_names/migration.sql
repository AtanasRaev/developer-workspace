BEGIN;
SET LOCAL lock_timeout = '2s';

-- All old rows have NULL. Enforce the check on writes without a table scan.
ALTER TABLE "HerdrDevice"
    ADD COLUMN "name" TEXT,
    ADD CONSTRAINT "HerdrDevice_name_check" CHECK (
        char_length("name") BETWEEN 1 AND 60
        AND "name" = btrim("name", U&' \00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\202F\205F\3000\FEFF')
        AND "name" COLLATE "C" !~ U&'[\0001-\001F\007F-\009F\061C\200E\200F\2028-\202E\2066-\2069]'
    ) NOT VALID;

DO $$
BEGIN
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT ("name"), INSERT ("name"), UPDATE ("name") ON "HerdrDevice" TO devws_app_runtime;
    END IF;
END;
$$;
COMMIT;
