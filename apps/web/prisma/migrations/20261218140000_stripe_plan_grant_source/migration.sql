-- This migration commits the new source before any statement can use it. Existing grants stay valid.
-- expand-contract-approved
BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TYPE "PlanGrantSource" ADD VALUE 'STRIPE';

COMMIT;
