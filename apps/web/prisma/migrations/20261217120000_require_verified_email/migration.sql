BEGIN;
SET LOCAL lock_timeout = '5s';

UPDATE "User" SET "emailVerified" = true WHERE NOT "emailVerified";

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'devws_app_runtime') THEN
        GRANT SELECT, INSERT, DELETE ON "Verification" TO devws_app_runtime;
        GRANT UPDATE (password, "updatedAt") ON "Account" TO devws_app_runtime;
    END IF;
END
$$;

COMMIT;
