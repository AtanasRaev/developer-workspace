BEGIN;

SET LOCAL lock_timeout = '5s';

-- Keep the existing authority of every token and the meaning of older receipts.
ALTER TABLE "ProjectTerminalToken" ADD COLUMN "control" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "ProjectTimerRequest" ADD COLUMN "terminalProjectId" UUID;
ALTER TABLE "ProjectTimerRequest"
  ADD CONSTRAINT "ProjectTimerRequest_terminal_control_check" CHECK (
    "terminalProjectId" IS NULL OR "action" IN ('pause', 'resume')
    OR ("action" = 'stop' AND "billable" IS FALSE)
  );

COMMIT;
