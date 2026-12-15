BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE "InvoicePayment" (
    "id" uuid PRIMARY KEY,
    "workspaceId" uuid NOT NULL,
    "invoiceId" uuid NOT NULL,
    "requestId" uuid NOT NULL,
    "amount" decimal(30, 2) NOT NULL,
    "paymentDate" date NOT NULL,
    "recordedAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT "InvoicePayment_scoped_id_key" UNIQUE ("workspaceId", "invoiceId", "id"),
    CONSTRAINT "InvoicePayment_request_key" UNIQUE ("workspaceId", "invoiceId", "requestId"),
    CONSTRAINT "InvoicePayment_amount_check" CHECK ("amount" > 0 AND "amount" <> 'NaN'::numeric),
    CONSTRAINT "InvoicePayment_paymentDate_check" CHECK ("paymentDate" BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
    CONSTRAINT "InvoicePayment_workspaceId_invoiceId_fkey" FOREIGN KEY ("workspaceId", "invoiceId")
        REFERENCES "Invoice" ("workspaceId", "id") ON DELETE CASCADE ON UPDATE NO ACTION
);

CREATE TABLE "InvoicePaymentReversal" (
    "id" uuid PRIMARY KEY,
    "workspaceId" uuid NOT NULL,
    "invoiceId" uuid NOT NULL,
    "paymentId" uuid NOT NULL,
    "recordedAt" timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
    CONSTRAINT "InvoicePaymentReversal_payment_key" UNIQUE ("workspaceId", "invoiceId", "paymentId"),
    CONSTRAINT "InvoicePaymentReversal_payment_fkey" FOREIGN KEY ("workspaceId", "invoiceId", "paymentId")
        REFERENCES "InvoicePayment" ("workspaceId", "invoiceId", "id") ON DELETE CASCADE ON UPDATE NO ACTION
);

REVOKE ALL ON "InvoicePayment", "InvoicePaymentReversal" FROM PUBLIC;

DO $access$
DECLARE
    entry record;
BEGIN
    FOR entry IN
        SELECT DISTINCT c.relname, a.grantee
        FROM pg_class c
        CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
        WHERE c.oid IN ('"InvoicePayment"'::regclass, '"InvoicePaymentReversal"'::regclass)
            AND a.grantee <> c.relowner AND a.grantee <> 0
    LOOP
        EXECUTE format('REVOKE ALL ON TABLE %I FROM %I', entry.relname, pg_get_userbyid(entry.grantee));
    END LOOP;

    IF to_regrole('devws_app_runtime') IS NOT NULL THEN
        GRANT SELECT, INSERT ON "InvoicePayment", "InvoicePaymentReversal" TO devws_app_runtime;
    END IF;
END;
$access$;

COMMIT;
