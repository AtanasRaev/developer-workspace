BEGIN;
SET LOCAL lock_timeout = '2s';

-- Start receipts have no time or entry IDs. Leave earlier entries unlinked.
ALTER TABLE "TimeEntry"
    ADD COLUMN "completedSessionId" UUID,
    ADD CONSTRAINT "TimeEntry_session_fkey"
    FOREIGN KEY ("workspaceId", "projectId", "completedSessionId")
    REFERENCES "CompletedTimerSession" ("workspaceId", "projectId", id)
    ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID;

DO $access$
BEGIN
    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        REVOKE UPDATE ON "TimeEntry" FROM devws_app_runtime;
        GRANT UPDATE ("startsAt", "endsAt", billable, revision, "updatedAt")
            ON "TimeEntry" TO devws_app_runtime;
    END IF;
END;
$access$;

COMMIT;
