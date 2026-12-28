BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "WorkspaceMember"
    VALIDATE CONSTRAINT "WorkspaceMember_lastActive_consent",
    VALIDATE CONSTRAINT "WorkspaceMember_lastActive_hour";

COMMIT;
