import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { receiveStripeWebhook, type ReconcileStripeGrant } from "@/modules/billing/webhook";
import { configureBillingTest, fakeCustomerId } from "../setup/billing";
import { captureLogs } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";
import { stripeEvent, stripeWebhookRequest } from "../setup/stripe-webhook";

const db = getDb();
const periodEnd = 1_800_000_000;
let userId: string;
let stripe: ReturnType<typeof configureBillingTest>;
const reconcile = vi.fn<ReconcileStripeGrant>(async () => {});

beforeEach(async () => {
  await resetTestDatabase(db);
  reconcile.mockReset();
  stripe = configureBillingTest();
  const user = await db.user.create({
    data: { name: "Synthetic account", email: "stripe@example.test" },
  });
  userId = user.id;
  await db.billingCustomer.create({ data: { userId, stripeCustomerId: fakeCustomerId(userId) } });
  stripe.retrieveSubscription.mockResolvedValue({
    id: "sub_synthetic",
    customer: fakeCustomerId(userId),
    status: "active",
    livemode: false,
    metadata: { userId },
    items: { data: [{ price: { id: "price_synthetic" }, current_period_end: periodEnd }] },
  });
});

afterEach(() => vi.unstubAllEnvs());
afterAll(() => db.$disconnect());

function completed() {
  return stripeEvent("checkout.session.completed", {
    object: "checkout.session",
    mode: "subscription",
    customer: fakeCustomerId(userId),
    subscription: "sub_synthetic",
    client_reference_id: userId,
    metadata: { userId },
  });
}

it("processes a verified event only once, also when the same delivery arrives concurrently", async () => {
  const event = completed();
  await Promise.all([
    receiveStripeWebhook(stripeWebhookRequest(event), reconcile),
    receiveStripeWebhook(stripeWebhookRequest(event), reconcile),
  ]);
  expect(await db.processedStripeEvent.count()).toBe(1);
  expect(
    await db.processedStripeEvent.findUnique({ where: { stripeEventId: event.id } }),
  ).toMatchObject({ eventType: event.type });
  expect(await db.billingCustomer.findUnique({ where: { userId } })).toMatchObject({
    stripeSubscriptionId: "sub_synthetic",
    subscriptionStatus: "active",
    currentPeriodEnd: new Date(periodEnd * 1000),
  });
  expect(reconcile).toHaveBeenCalledOnce();
  expect(reconcile).toHaveBeenCalledWith(expect.anything(), userId);
  expect(await db.billingSubscription.count()).toBe(1);
  expect(stripe.retrieveSubscription).toHaveBeenCalledOnce();
});

it("rolls back the receipt and customer update when the grant effect fails, and accepts a retry", async () => {
  const event = completed();
  reconcile.mockRejectedValueOnce(new Error("Synthetic grant failure"));
  await expect(receiveStripeWebhook(stripeWebhookRequest(event), reconcile)).rejects.toThrow(
    "Synthetic grant failure",
  );
  expect(await db.processedStripeEvent.count()).toBe(0);
  expect(await db.billingSubscription.count()).toBe(0);
  expect(await db.billingCustomer.findUnique({ where: { userId } })).toMatchObject({
    stripeSubscriptionId: null,
    subscriptionStatus: null,
    currentPeriodEnd: null,
  });
  await receiveStripeWebhook(stripeWebhookRequest(event), reconcile);
  expect(await db.processedStripeEvent.count()).toBe(1);
  expect(await db.billingCustomer.findUnique({ where: { userId } })).toMatchObject({
    stripeSubscriptionId: "sub_synthetic",
  });
});

it("records unmatched and unhandled events without applying a grant or exposing payload fields", async () => {
  const unknown = stripeEvent("customer.subscription.updated", {
    object: "subscription",
    id: "sub_other",
    customer: "cus_unknown",
    email: "private@example.invalid",
  });
  const unhandled = stripeEvent("invoice.paid", { private: "synthetic-payload" });
  const logs = captureLogs();
  try {
    await receiveStripeWebhook(stripeWebhookRequest(unknown), reconcile);
    await receiveStripeWebhook(stripeWebhookRequest(unhandled), reconcile);
    expect(await db.processedStripeEvent.count()).toBe(2);
    expect(await db.billingCustomer.findUnique({ where: { userId } })).toMatchObject({
      stripeSubscriptionId: null,
    });
    expect(reconcile).not.toHaveBeenCalled();
    expect(stripe.retrieveSubscription).not.toHaveBeenCalled();
    expect(logs.lines()).toEqual([
      expect.objectContaining({
        event: "billing.stripe_event_ignored",
        stripeEventId: unknown.id,
        eventType: unknown.type,
      }),
    ]);
    expect(logs.text()).not.toContain("private@example.invalid");
    expect(logs.text()).not.toContain("cus_unknown");
    expect(logs.text()).not.toContain("synthetic-payload");
  } finally {
    logs.restore();
  }
});
