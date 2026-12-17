BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "PlatformAuditEvent" VALIDATE CONSTRAINT "PlatformAuditEvent_action_metadata";

COMMIT;
