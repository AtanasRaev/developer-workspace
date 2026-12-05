BEGIN;

SET LOCAL lock_timeout = '5s';

CREATE TYPE "ProjectTerminalTokenPurpose" AS ENUM ('TIMER', 'TASK_READ');

ALTER TABLE "ProjectTerminalToken"
  ADD COLUMN "purpose" "ProjectTerminalTokenPurpose" NOT NULL DEFAULT 'TIMER',
  ADD CONSTRAINT "ProjectTerminalToken_purpose_control_check"
    CHECK ("purpose" = 'TIMER' OR "control" IS FALSE);

COMMIT;
