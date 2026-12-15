BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE INDEX "TimeEntry_workspaceId_startsAt_id_idx"
    ON "TimeEntry" ("workspaceId", "startsAt", "id");

COMMIT;
