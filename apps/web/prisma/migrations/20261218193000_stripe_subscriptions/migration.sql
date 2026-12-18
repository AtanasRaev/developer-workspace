BEGIN;
SET LOCAL lock_timeout = '2s';

CREATE TABLE "BillingSubscription" (
    "stripeSubscriptionId" TEXT NOT NULL PRIMARY KEY,
    "userId" UUID NOT NULL,
    "subscriptionStatus" TEXT NOT NULL,
    "currentPeriodEnd" TIMESTAMPTZ(3),
    "givesPro" BOOLEAN NOT NULL,
    "deleted" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "BillingSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "BillingCustomer"("userId")
        ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "BillingSubscription_userId_givesPro_idx" ON "BillingSubscription" ("userId", "givesPro");

INSERT INTO "BillingSubscription" ("stripeSubscriptionId", "userId", "subscriptionStatus", "currentPeriodEnd", "givesPro")
SELECT "stripeSubscriptionId", "userId", "subscriptionStatus", "currentPeriodEnd",
    "subscriptionStatus" IN ('active', 'trialing') AND "currentPeriodEnd" IS NOT NULL
FROM "BillingCustomer"
WHERE "stripeSubscriptionId" IS NOT NULL AND "subscriptionStatus" IS NOT NULL;

REVOKE ALL ON "BillingSubscription" FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'devws_app_runtime') THEN
        REVOKE ALL ON "BillingSubscription" FROM devws_app_runtime;
        GRANT SELECT, INSERT ON "BillingSubscription" TO devws_app_runtime;
        GRANT UPDATE ("subscriptionStatus", "currentPeriodEnd", "givesPro", "deleted")
            ON "BillingSubscription" TO devws_app_runtime;
    END IF;
END
$$;

COMMIT;
