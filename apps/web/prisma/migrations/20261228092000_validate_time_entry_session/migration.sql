BEGIN;
SET LOCAL lock_timeout = '2s';
ALTER TABLE "TimeEntry" VALIDATE CONSTRAINT "TimeEntry_session_fkey";
COMMIT;
