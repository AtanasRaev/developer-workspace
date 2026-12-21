BEGIN;
SET LOCAL lock_timeout = '2s';

-- A constant default marks existing receipts without rewriting the table.
-- Keep this default for receipts that arrive during the concurrent index build.
ALTER TABLE "HerdrSubmission" ADD COLUMN "observationIdsPending" boolean NOT NULL DEFAULT true;

COMMIT;
