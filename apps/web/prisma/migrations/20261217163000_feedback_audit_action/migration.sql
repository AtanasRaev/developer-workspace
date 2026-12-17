-- This migration commits the new value before any statement can use it. Existing actions stay valid.
-- expand-contract-approved
BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TYPE "PlatformAuditAction" ADD VALUE 'FEEDBACK_STATUS_CHANGED';

COMMIT;
