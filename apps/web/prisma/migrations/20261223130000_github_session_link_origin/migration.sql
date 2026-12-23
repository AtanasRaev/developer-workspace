BEGIN;
SET LOCAL lock_timeout = '2s';

-- Historical values survive disconnect. A null connection ID denotes the pilot.
ALTER TABLE "CompletedTimerSessionPullRequest"
    ADD COLUMN "connectionId" UUID,
    ADD COLUMN "accountId" VARCHAR(16);

COMMIT;
