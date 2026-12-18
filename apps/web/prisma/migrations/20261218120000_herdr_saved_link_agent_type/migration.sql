BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "HerdrAssociation" ADD COLUMN "agentType" TEXT;

DO $$
BEGIN
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT INSERT ("agentType") ON "HerdrAssociation" TO devws_app_runtime;
    END IF;
END;
$$;

COMMIT;
