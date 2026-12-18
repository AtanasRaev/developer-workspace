import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { getLogger } from "@/lib/logger";
import { reconcileStripeGrant } from "@/modules/plans/stripe-grants";
import { resolveStripeEventEffect } from "./webhook-event";
import { readStripeWebhookRequest } from "./webhook-request";

export type ReconcileStripeGrant = (
  tx: Prisma.TransactionClient,
  userId: string,
  givesPro: boolean,
) => Promise<void>;

export async function receiveStripeWebhook(
  request: Request,
  reconcileGrant: ReconcileStripeGrant = reconcileStripeGrant,
) {
  const { config, event } = await readStripeWebhookRequest(request);
  const outcome = await getDb().$transaction(
    async (tx) => {
      const receipt = await tx.processedStripeEvent.createMany({
        data: { stripeEventId: event.id, eventType: event.type },
        skipDuplicates: true,
      });
      if (receipt.count === 0) return "duplicate";

      const effect = await resolveStripeEventEffect(tx, event, config);
      if (effect.kind !== "subscription") return effect.kind;
      await tx.billingCustomer.update({
        where: { userId: effect.userId },
        data: {
          stripeSubscriptionId: effect.subscriptionId,
          subscriptionStatus: effect.status,
          currentPeriodEnd: effect.periodEnd,
        },
      });
      await reconcileGrant(tx, effect.userId, effect.givesPro);
      return "applied";
    },
    { timeout: 30_000 },
  );

  if (outcome === "ignored") {
    getLogger({ bindRequest: false }).info(
      { event: "billing.stripe_event_ignored", stripeEventId: event.id, eventType: event.type },
      "Stripe event ignored",
    );
  }
}
