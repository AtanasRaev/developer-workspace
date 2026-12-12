BEGIN;

-- Keep existing rows as NULL. PostgreSQL gives each new membership its own version.
ALTER TABLE "WorkspaceMember" ADD COLUMN "membershipVersion" UUID;
ALTER TABLE "WorkspaceMember" ALTER COLUMN "membershipVersion" SET DEFAULT pg_catalog.gen_random_uuid();

-- A fresh runtime role receives the same grant from webhook-db-roles.
DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'devws_app_runtime') THEN
        GRANT DELETE ON "WorkspaceMember" TO devws_app_runtime;
    END IF;
END
$$;

COMMIT;
