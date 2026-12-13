BEGIN;

ALTER TABLE "Task" ADD COLUMN "completedAssignees" JSONB;

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'devws_app_runtime') THEN
        GRANT UPDATE ("ownerId") ON "Workspace" TO devws_app_runtime;
    END IF;
END $$;

COMMIT;
