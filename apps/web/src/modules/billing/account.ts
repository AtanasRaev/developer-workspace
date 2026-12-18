import "server-only";
import { getDb } from "@/lib/db";
import { effectivePlanOf, resolveCurrentGrant } from "@/modules/plans/resolver";
import { getBillingConfig } from "./config";

/** Read the plan and saved Stripe subscription from the same database snapshot. */
export async function getAccountBilling(userId: string, db = getDb()) {
  const enabled = getBillingConfig().enabled;
  return db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET TRANSACTION READ ONLY`;
      const grant = await resolveCurrentGrant(userId, tx);
      const customer = await tx.billingCustomer.findUnique({
        where: { userId },
        select: { stripeSubscriptionId: true, subscriptionStatus: true, currentPeriodEnd: true },
      });
      return {
        enabled,
        plan: effectivePlanOf(grant),
        source: grant?.source ?? null,
        hasCustomer: customer !== null,
        subscription: customer?.stripeSubscriptionId
          ? {
              status: customer.subscriptionStatus,
              currentPeriodEnd: customer.currentPeriodEnd?.toISOString() ?? null,
            }
          : null,
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

export type AccountBilling = Awaited<ReturnType<typeof getAccountBilling>>;
