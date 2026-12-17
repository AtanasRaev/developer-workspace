-- The validated replacement preserves the existing rules for role and plan events.
-- expand-contract-approved
BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "PlatformAuditEvent" DROP CONSTRAINT "PlatformAuditEvent_metadata";

COMMIT;
