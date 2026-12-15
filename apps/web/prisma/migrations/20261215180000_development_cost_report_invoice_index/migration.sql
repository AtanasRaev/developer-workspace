BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE INDEX "Invoice_workspaceId_finalizedAt_idx"
    ON "Invoice" ("workspaceId", "finalizedAt")
    WHERE "finalizedAt" IS NOT NULL;

COMMIT;
