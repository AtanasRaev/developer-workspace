import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { getLogger } from "@/lib/logger";
import { reconcileStripeGrant } from "@/modules/plans/stripe-grants";
import { resolveStripeEventEffect } from "./webhook-event";
import { readStripeWebhookRequest } from "./webhook-request";

export type ReconcileStripeGrant = (tx: Prisma.TransactionClient, userId: string) => Promise<void>;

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
      const state = {
        subscriptionStatus: effect.status,
        currentPeriodEnd: effect.periodEnd,
        givesPro: effect.givesPro,
        deleted: effect.deleted,
      };
      await tx.billingSubscription.upsert({
        where: { stripeSubscriptionId: effect.subscriptionId, userId: effect.userId },
        create: { stripeSubscriptionId: effect.subscriptionId, userId: effect.userId, ...state },
        update: state,
      });
      // Show a qualifying subscription while one exists. Otherwise show the latest change.
      const active = await tx.billingSubscription.findFirst({
        where: { userId: effect.userId, givesPro: true },
        orderBy: [{ currentPeriodEnd: "desc" }, { stripeSubscriptionId: "asc" }],
      });
      await tx.billingCustomer.update({
        where: { userId: effect.userId },
        data: {
          stripeSubscriptionId: active?.stripeSubscriptionId ?? effect.subscriptionId,
          subscriptionStatus: active?.subscriptionStatus ?? effect.status,
          currentPeriodEnd: active ? active.currentPeriodEnd : effect.periodEnd,
        },
      });
      await reconcileGrant(tx, effect.userId);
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
