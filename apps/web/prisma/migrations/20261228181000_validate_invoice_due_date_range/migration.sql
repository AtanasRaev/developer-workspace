BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "Invoice" VALIDATE CONSTRAINT "Invoice_dueDate_range_check";

COMMIT;
