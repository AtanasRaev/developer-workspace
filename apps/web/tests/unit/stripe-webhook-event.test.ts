import { beforeEach, expect, it, vi } from "vitest";
import type { Prisma } from "@/generated/prisma/client";
import { lockPlanGrants } from "@/modules/plans/grant-lock";
import { createStripeBillingClient } from "@/modules/billing/stripe-client";
import { resolveStripeEventEffect } from "@/modules/billing/webhook-event";
import type { StripeWebhookEvent } from "@/modules/billing/webhook-request";
import { fakeStripeClient } from "../setup/billing";

vi.mock("@/modules/plans/grant-lock", () => ({ lockPlanGrants: vi.fn(async () => {}) }));
vi.mock("@/modules/billing/stripe-client", () => ({ createStripeBillingClient: vi.fn() }));

const userId = "00000000-0000-4000-8000-000000000001";
const otherUserId = "00000000-0000-4000-8000-000000000002";
const customer = {
  userId,
  stripeCustomerId: "cus_synthetic",
  stripeSubscriptionId: "sub_synthetic",
  subscriptionStatus: "active",
  currentPeriodEnd: null,
};
const config = {
  enabled: true as const,
  STRIPE_SECRET_KEY: "sk_test_synthetic",
  STRIPE_WEBHOOK_SECRET: "whsec_synthetic",
  STRIPE_PRO_PRICE_ID: "price_synthetic",
};
const periodEnd = 1_800_000_000;
const stripe = fakeStripeClient();
const findUnique = vi.fn();
const findSubscription = vi.fn();
const tx = {
  billingCustomer: { findUnique },
  billingSubscription: { findUnique: findSubscription },
} as unknown as Prisma.TransactionClient;

function subscription(status = "active") {
  return {
    id: customer.stripeSubscriptionId,
    customer: customer.stripeCustomerId,
    livemode: false,
    status,
    metadata: { userId },
    items: {
      data: [
        { price: { id: "price_other" }, current_period_end: periodEnd + 60 },
        { price: { id: config.STRIPE_PRO_PRICE_ID }, current_period_end: periodEnd },
      ],
    },
  };
}

function event(type: string, object: unknown): StripeWebhookEvent {
  return { id: "evt_synthetic", type, livemode: false, data: { object } };
}

beforeEach(() => {
  vi.resetAllMocks();
  findUnique.mockResolvedValue(customer);
  findSubscription.mockResolvedValue(null);
  vi.mocked(createStripeBillingClient).mockReturnValue(stripe);
  stripe.retrieveSubscription.mockResolvedValue(subscription());
});

it("resolves a Checkout reference and reads the period of the configured Pro item", async () => {
  const checkout = event("checkout.session.completed", {
    object: "checkout.session",
    mode: "subscription",
    customer: customer.stripeCustomerId,
    subscription: customer.stripeSubscriptionId,
    client_reference_id: userId,
    metadata: { userId },
  });
  expect(await resolveStripeEventEffect(tx, checkout, config)).toEqual({
    kind: "subscription",
    userId,
    subscriptionId: customer.stripeSubscriptionId,
    status: "active",
    periodEnd: new Date(periodEnd * 1000),
    givesPro: true,
    deleted: false,
  });
  expect(lockPlanGrants).toHaveBeenCalledWith(tx, userId);
  expect(stripe.retrieveSubscription).toHaveBeenCalledWith(customer.stripeSubscriptionId);
});

it.each(["active", "trialing", "past_due", "canceled"])(
  "reconciles an update against current Stripe status %s",
  async (status) => {
    stripe.retrieveSubscription.mockResolvedValue(subscription(status));
    const updated = event("customer.subscription.updated", {
      object: "subscription",
      ...subscription("active"),
    });
    expect(await resolveStripeEventEffect(tx, updated, config)).toMatchObject({
      status,
      periodEnd: new Date(periodEnd * 1000),
      givesPro: ["active", "trialing"].includes(status),
    });
  },
);

it("uses the signed deletion state and does not retrieve the deleted subscription", async () => {
  const deleted = event("customer.subscription.deleted", {
    object: "subscription",
    ...subscription("canceled"),
  });
  expect(await resolveStripeEventEffect(tx, deleted, config)).toMatchObject({
    status: "canceled",
    givesPro: false,
  });
  expect(stripe.retrieveSubscription).not.toHaveBeenCalled();
});

it("ignores an unknown customer and an inconsistent Checkout user without a Stripe request", async () => {
  const checkout = event("checkout.session.completed", {
    object: "checkout.session",
    mode: "subscription",
    customer: customer.stripeCustomerId,
    subscription: customer.stripeSubscriptionId,
    client_reference_id: userId,
    metadata: { userId: otherUserId },
  });
  expect(await resolveStripeEventEffect(tx, checkout, config)).toEqual({ kind: "ignored" });
  findUnique.mockResolvedValueOnce(null);
  expect(
    await resolveStripeEventEffect(
      tx,
      event("customer.subscription.updated", { object: "subscription", ...subscription() }),
      config,
    ),
  ).toEqual({ kind: "ignored" });
  expect(stripe.retrieveSubscription).not.toHaveBeenCalled();
});

it("records a deletion for a different subscription of the same customer", async () => {
  const deleted = event("customer.subscription.deleted", {
    object: "subscription",
    ...subscription("canceled"),
    id: "sub_old",
  });
  expect(await resolveStripeEventEffect(tx, deleted, config)).toMatchObject({
    kind: "subscription",
    subscriptionId: "sub_old",
    givesPro: false,
    deleted: true,
  });
  expect(stripe.retrieveSubscription).not.toHaveBeenCalled();
});

it("ignores stale updates and Checkout completions for a deleted subscription", async () => {
  findSubscription.mockResolvedValue({ userId, deleted: true });
  expect(
    await resolveStripeEventEffect(
      tx,
      event("customer.subscription.updated", { object: "subscription", ...subscription() }),
      config,
    ),
  ).toEqual({ kind: "ignored" });
  expect(
    await resolveStripeEventEffect(
      tx,
      event("checkout.session.completed", {
        object: "checkout.session",
        mode: "subscription",
        customer: customer.stripeCustomerId,
        subscription: customer.stripeSubscriptionId,
        client_reference_id: userId,
      }),
      config,
    ),
  ).toEqual({ kind: "ignored" });
  expect(stripe.retrieveSubscription).not.toHaveBeenCalled();
});
