BEGIN;
SET LOCAL lock_timeout = '2s';

ALTER TABLE "InvoiceLine" VALIDATE CONSTRAINT "InvoiceLine_text_check";

COMMIT;
