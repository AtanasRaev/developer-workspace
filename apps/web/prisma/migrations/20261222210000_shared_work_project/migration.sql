BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "WorkspaceMember"
    ADD COLUMN "shareWorkProject" BOOLEAN NOT NULL DEFAULT false,
    ADD CONSTRAINT "WorkspaceMember_project_requires_status"
        CHECK (NOT "shareWorkProject" OR "shareWorkStatus");

COMMIT;
