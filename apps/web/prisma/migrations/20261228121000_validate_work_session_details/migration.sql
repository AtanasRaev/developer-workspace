BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "ProjectTimer"
    VALIDATE CONSTRAINT "ProjectTimer_task_fkey",
    VALIDATE CONSTRAINT "ProjectTimer_description_check",
    VALIDATE CONSTRAINT "ProjectTimer_details_check";

ALTER TABLE "TeamProjectTimer"
    VALIDATE CONSTRAINT "TeamProjectTimer_task_fkey",
    VALIDATE CONSTRAINT "TeamProjectTimer_description_check",
    VALIDATE CONSTRAINT "TeamProjectTimer_details_check";

ALTER TABLE "CompletedTimerSession"
    VALIDATE CONSTRAINT "CompletedTimerSession_task_fkey",
    VALIDATE CONSTRAINT "CompletedTimerSession_description_check",
    VALIDATE CONSTRAINT "CompletedTimerSession_revision_check";

ALTER TABLE "TimeEntry"
    VALIDATE CONSTRAINT "TimeEntry_task_fkey",
    VALIDATE CONSTRAINT "TimeEntry_description_check",
    VALIDATE CONSTRAINT "TimeEntry_details_check";

COMMIT;
