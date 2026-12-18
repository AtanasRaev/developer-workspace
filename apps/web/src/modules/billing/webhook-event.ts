import "server-only";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { lockPlanGrants } from "@/modules/plans/grant-lock";
import type { EnabledBillingEnv } from "./config";
import { createStripeBillingClient } from "./stripe-client";
import type { StripeWebhookEvent } from "./webhook-request";

const customerId = z
  .string()
  .regex(/^cus_[A-Za-z0-9_-]+$/)
  .max(128);
const subscriptionId = z
  .string()
  .regex(/^sub_[A-Za-z0-9_-]+$/)
  .max(128);
const customerReference = z
  .union([customerId, z.object({ id: customerId })])
  .transform((value) => (typeof value === "string" ? value : value.id));
const subscriptionReference = z
  .union([subscriptionId, z.object({ id: subscriptionId })])
  .transform((value) => (typeof value === "string" ? value : value.id));
const metadata = z.object({ userId: z.string().optional() }).nullish();
const checkoutSchema = z.object({
  object: z.literal("checkout.session"),
  mode: z.string(),
  customer: customerReference.nullish(),
  subscription: subscriptionReference.nullish(),
  client_reference_id: z.string().nullish(),
  metadata,
});

const subscriptionIdentity = z.object({
  id: subscriptionId,
  customer: customerReference,
  metadata,
});
const subscriptionState = subscriptionIdentity.extend({
  livemode: z.literal(false),
  status: z
    .string()
    .regex(/^[a-z_]+$/)
    .max(64),
  items: z.object({
    data: z.array(
      z.object({
        price: z.object({ id: z.string() }),
        current_period_end: z.number().int().min(0).max(253402300799),
      }),
    ),
  }),
});
const uuid = z.uuid();

type Reference = {
  kind: "checkout" | "updated" | "deleted";
  customerId: string;
  subscriptionId: string;
  userId?: string;
};

export type StripeSubscriptionChange = {
  kind: "subscription";
  userId: string;
  subscriptionId: string;
  status: string;
  periodEnd: Date | null;
  givesPro: boolean;
  deleted: boolean;
};

export type StripeEventEffect = StripeSubscriptionChange | { kind: "ignored" | "unhandled" };

function referenceForEvent(event: StripeWebhookEvent): Reference | "ignored" | "unhandled" {
  if (event.type === "checkout.session.completed") {
    const result = checkoutSchema.safeParse(event.data.object);
    if (!result.success) return "ignored";
    const session = result.data;
    if (session.mode !== "subscription") return "unhandled";
    const userId = uuid.safeParse(session.client_reference_id ?? session.metadata?.userId);
    if (!userId.success || !session.customer || !session.subscription) return "ignored";
    if (
      session.metadata?.userId !== undefined &&
      session.metadata.userId.toLowerCase() !== userId.data.toLowerCase()
    ) {
      return "ignored";
    }
    return {
      kind: "checkout",
      customerId: session.customer,
      subscriptionId: session.subscription,
      userId: userId.data.toLowerCase(),
    };
  }
  if (
    event.type === "customer.subscription.updated" ||
    event.type === "customer.subscription.deleted"
  ) {
    const result = subscriptionIdentity
      .extend({ object: z.literal("subscription") })
      .safeParse(event.data.object);
    if (!result.success) return "ignored";
    const userId = result.data.metadata?.userId;
    if (userId !== undefined && !uuid.safeParse(userId).success) return "ignored";
    return {
      kind: event.type === "customer.subscription.updated" ? "updated" : "deleted",
      customerId: result.data.customer,
      subscriptionId: result.data.id,
      userId: userId?.toLowerCase(),
    };
  }
  return "unhandled";
}

const activeStatus = (status: string | null) => status === "active" || status === "trialing";

export async function resolveStripeEventEffect(
  tx: Prisma.TransactionClient,
  event: StripeWebhookEvent,
  config: EnabledBillingEnv,
): Promise<StripeEventEffect> {
  const reference = referenceForEvent(event);
  if (typeof reference === "string") return { kind: reference };

  const candidate = await tx.billingCustomer.findUnique({
    where: { stripeCustomerId: reference.customerId },
    select: { userId: true },
  });
  if (!candidate || (reference.userId && reference.userId !== candidate.userId))
    return { kind: "ignored" };
  await lockPlanGrants(tx, candidate.userId);
  // The account can change while the lock is pending.
  const customer = await tx.billingCustomer.findUnique({ where: { userId: candidate.userId } });
  if (!customer || customer.stripeCustomerId !== reference.customerId) return { kind: "ignored" };
  const saved = await tx.billingSubscription.findUnique({
    where: { stripeSubscriptionId: reference.subscriptionId },
    select: { userId: true, deleted: true },
  });
  if (saved && (saved.userId !== customer.userId || saved.deleted)) {
    return { kind: "ignored" };
  }

  // An old update can arrive after a newer one. Read the current subscription while holding the
  // per-user lock. A deleted subscription cannot become active again.
  let state: z.infer<typeof subscriptionState>;
  try {
    state = subscriptionState.parse(
      reference.kind === "deleted"
        ? event.data.object
        : await createStripeBillingClient(config).retrieveSubscription(reference.subscriptionId),
    );
  } catch {
    throw new ApiError("SERVICE_UNAVAILABLE");
  }
  if (
    state.id !== reference.subscriptionId ||
    state.customer !== customer.stripeCustomerId ||
    (state.metadata?.userId !== undefined &&
      state.metadata.userId.toLowerCase() !== customer.userId)
  ) {
    return { kind: "ignored" };
  }
  const proItem = state.items.data.find((item) => item.price.id === config.STRIPE_PRO_PRICE_ID);
  if (!proItem && !saved) return { kind: "ignored" };
  return {
    kind: "subscription",
    userId: customer.userId,
    subscriptionId: state.id,
    status: state.status,
    periodEnd: proItem ? new Date(proItem.current_period_end * 1000) : null,
    givesPro: reference.kind !== "deleted" && activeStatus(state.status) && !!proItem,
    deleted: reference.kind === "deleted",
  };
}
