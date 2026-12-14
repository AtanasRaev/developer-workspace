BEGIN;

CREATE INDEX "TimeEntry_workspaceId_startsAt_id_idx"
    ON "TimeEntry" ("workspaceId", "startsAt", "id");

COMMIT;
