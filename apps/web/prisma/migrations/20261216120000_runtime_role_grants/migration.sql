BEGIN;

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'devws_app_runtime') THEN
        REVOKE UPDATE, DELETE ON "Account" FROM devws_app_runtime;
        REVOKE UPDATE ON "UserPreferences" FROM devws_app_runtime;
        REVOKE ALL ON "Verification" FROM devws_app_runtime;
    END IF;
END
$$;

COMMIT;
