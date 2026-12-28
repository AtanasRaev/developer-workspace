BEGIN;
SET LOCAL lock_timeout = '2s';

DO $$
BEGIN
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT UPDATE ("name") ON "Workspace" TO devws_app_runtime;
    END IF;
END
$$;
COMMIT;
