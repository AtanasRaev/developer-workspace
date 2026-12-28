BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "Invoice"
    ADD CONSTRAINT "Invoice_dueDate_range_check" CHECK (
        "dueDate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'
    ) NOT VALID;

COMMIT;
