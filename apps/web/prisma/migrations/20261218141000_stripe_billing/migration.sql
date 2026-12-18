BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TABLE "BillingCustomer" (
    "userId" UUID NOT NULL PRIMARY KEY,
    "stripeCustomerId" TEXT NOT NULL,
    "stripeSubscriptionId" TEXT,
    "subscriptionStatus" TEXT,
    "currentPeriodEnd" TIMESTAMPTZ(3),
    CONSTRAINT "BillingCustomer_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "BillingCustomer_stripeCustomerId_key" ON "BillingCustomer" ("stripeCustomerId");

CREATE TABLE "ProcessedStripeEvent" (
    "stripeEventId" TEXT NOT NULL PRIMARY KEY,
    "eventType" TEXT NOT NULL,
    "processedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

REVOKE ALL ON "BillingCustomer", "ProcessedStripeEvent" FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'devws_app_runtime') THEN
        REVOKE ALL ON "BillingCustomer", "ProcessedStripeEvent" FROM devws_app_runtime;
        GRANT SELECT, INSERT ON "BillingCustomer", "ProcessedStripeEvent" TO devws_app_runtime;
        GRANT UPDATE ("stripeSubscriptionId", "subscriptionStatus", "currentPeriodEnd")
            ON "BillingCustomer" TO devws_app_runtime;
    END IF;
END
$$;

COMMIT;
