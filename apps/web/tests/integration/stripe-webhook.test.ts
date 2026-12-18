import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST as post } from "@/app/api/stripe/webhook/route";
import { getDb } from "@/lib/db";
import { getAccountBilling } from "@/modules/billing/account";
import { STRIPE_WEBHOOK_MAX_BYTES } from "@/modules/billing/webhook-request";
import {
  getAdminUserGrantHistory,
  getAdminUserGrants,
  grantPlan,
  revokePlan,
} from "@/modules/plans/admin";
import { resolveCurrentPlan } from "@/modules/plans/resolver";
import { STRIPE_SYSTEM_ACTOR_ID } from "@/modules/plans/stripe-grants";
import { BASE_URL } from "../setup/auth-request";
import { configureBillingTest, fakeCustomerId } from "../setup/billing";
import { resetTestDatabase } from "../setup/reset-db";
import {
  signStripePayload,
  stripeEvent,
  stripeWebhookPath,
  stripeWebhookRequest,
} from "../setup/stripe-webhook";

const db = getDb();
const periodEnd = 1_800_000_000;
let userId: string;
let stripe: ReturnType<typeof configureBillingTest>;

beforeEach(async () => {
  await resetTestDatabase(db);
  stripe = configureBillingTest();
  const user = await db.user.create({
    data: { name: "Synthetic account", email: "stripe@example.test" },
  });
  userId = user.id;
  await db.billingCustomer.create({ data: { userId, stripeCustomerId: fakeCustomerId(userId) } });
  stripe.retrieveSubscription.mockResolvedValue(subscription());
});

afterEach(() => vi.unstubAllEnvs());
afterAll(() => db.$disconnect());

function subscription(status = "active", id = "sub_synthetic") {
  return {
    id,
    customer: fakeCustomerId(userId),
    status,
    livemode: false,
    metadata: { userId },
    items: { data: [{ price: { id: "price_synthetic" }, current_period_end: periodEnd }] },
  };
}

function checkout(reference = userId, id = "sub_synthetic") {
  return stripeEvent("checkout.session.completed", {
    object: "checkout.session",
    mode: "subscription",
    customer: fakeCustomerId(userId),
    subscription: id,
    client_reference_id: reference,
    metadata: { userId: reference },
  });
}

function update(status: string, id = "sub_synthetic") {
  stripe.retrieveSubscription.mockResolvedValue(subscription(status, id));
  return stripeEvent("customer.subscription.updated", {
    object: "subscription",
    ...subscription(status, id),
  });
}

it.each(["end-first", "active-first"] as const)(
  "keeps one Stripe grant while the second subscription qualifies (%s)",
  async (order) => {
    const first = "sub_first";
    const second = "sub_second";
    stripe.retrieveSubscription.mockResolvedValue(subscription("active", first));
    const checkoutA = checkout(userId, first);
    await deliver(checkoutA);
    stripe.retrieveSubscription.mockResolvedValue(subscription("trialing", second));
    const checkoutB = checkout(userId, second);
    await deliver(checkoutB);
    const grant = await db.planGrant.findFirstOrThrow({ where: { userId, source: "STRIPE" } });
    const endA = stripeEvent("customer.subscription.deleted", {
      object: "subscription",
      ...subscription("canceled", first),
    });
    const activeB = update("active", second);
    for (const event of order === "end-first" ? [endA, activeB] : [activeB, endA]) {
      await deliver(event);
      expect(await resolveCurrentPlan(userId)).toMatchObject({ plan: "PRO", grantId: grant.id });
      await deliver(event);
    }
    // A prior active update and a late checkout for the deleted subscription cannot restore it.
    await deliver(update("active", first));
    await deliver(checkout(userId, first));
    expect(
      await db.billingSubscription.findUnique({ where: { stripeSubscriptionId: first } }),
    ).toMatchObject({ deleted: true, givesPro: false });
    expect(await db.billingCustomer.findUnique({ where: { userId } })).toMatchObject({
      stripeSubscriptionId: second,
      subscriptionStatus: "active",
    });
    expect(await db.planGrant.count({ where: { userId, source: "STRIPE" } })).toBe(1);
    expect(await db.platformAuditEvent.count({ where: { action: "PLAN_REVOKED" } })).toBe(0);

    await deliver(update("past_due", second));
    // Deliver an old active snapshot while Stripe still reports past due.
    await deliver(
      stripeEvent("customer.subscription.updated", {
        object: "subscription",
        ...subscription("active", second),
      }),
    );
    expect(await resolveCurrentPlan(userId)).toMatchObject({ plan: "FREE" });
    expect(await db.planGrant.count({ where: { userId, source: "STRIPE" } })).toBe(1);
    expect(await db.platformAuditEvent.count({ where: { action: "PLAN_REVOKED" } })).toBe(1);
  },
);

async function deliver(event: ReturnType<typeof stripeEvent>) {
  const response = await post(stripeWebhookRequest(event));
  expect(response.status).toBe(200);
  expect(await response.text()).toBe("");
}

it("rejects invalid signatures, missing signatures, stale timestamps, oversized bodies and disabled billing", async () => {
  const event = checkout();
  const body = JSON.stringify(event);
  const invalid = stripeWebhookRequest(event, {
    "stripe-signature": signStripePayload(body, "whsec_wrong"),
  });
  const stale = stripeWebhookRequest(event, {
    "stripe-signature": signStripePayload(
      body,
      "whsec_synthetic",
      Math.floor(Date.now() / 1000) - 600,
    ),
  });
  const missing = stripeWebhookRequest(event);
  missing.headers.delete("stripe-signature");
  for (const request of [invalid, stale, missing]) {
    const response = await post(request);
    expect(response.status).toBe(400);
    expect((await response.json()).error).toMatchObject({ code: "VALIDATION_ERROR" });
  }
  const oversized = "a".repeat(STRIPE_WEBHOOK_MAX_BYTES + 1);
  expect(
    (
      await post(
        new Request(`${BASE_URL}${stripeWebhookPath}`, {
          method: "POST",
          body: oversized,
          headers: { "stripe-signature": signStripePayload(oversized) },
        }),
      )
    ).status,
  ).toBe(413);
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
  expect((await post(stripeWebhookRequest(event))).status).toBe(503);
  expect(await db.processedStripeEvent.count()).toBe(0);
  expect(await db.planGrant.count()).toBe(0);
  expect(stripe.retrieveSubscription).not.toHaveBeenCalled();
});

it("stores the checkout subscription and creates a single audited Pro grant for duplicate deliveries", async () => {
  const event = checkout();
  await Promise.all([deliver(event), deliver(event)]);
  expect(await db.processedStripeEvent.count()).toBe(1);
  expect(await db.billingCustomer.findUnique({ where: { userId } })).toMatchObject({
    stripeSubscriptionId: "sub_synthetic",
    subscriptionStatus: "active",
    currentPeriodEnd: new Date(periodEnd * 1000),
  });
  const grant = await db.planGrant.findFirstOrThrow({ where: { userId, source: "STRIPE" } });
  expect(grant).toMatchObject({
    plan: "PRO",
    endsAt: null,
    revokedAt: null,
    grantedBy: STRIPE_SYSTEM_ACTOR_ID,
  });
  expect(await db.planGrant.count()).toBe(1);
  expect(await db.platformAuditEvent.findMany()).toEqual([
    expect.objectContaining({
      action: "PLAN_GRANTED",
      actorId: STRIPE_SYSTEM_ACTOR_ID,
      targetUserId: userId,
      grantId: grant.id,
    }),
  ]);
  expect(await resolveCurrentPlan(userId)).toMatchObject({ plan: "PRO", grantId: grant.id });
});

it("creates Pro for trialing, ends it for past due or canceled, and handles subscription deletion", async () => {
  await deliver(update("trialing"));
  const first = await db.planGrant.findFirstOrThrow({ where: { userId, source: "STRIPE" } });
  await deliver(update("active"));
  expect(await db.planGrant.count()).toBe(1);
  await deliver(update("past_due"));
  expect(await db.billingCustomer.findUnique({ where: { userId } })).toMatchObject({
    subscriptionStatus: "past_due",
    currentPeriodEnd: new Date(periodEnd * 1000),
  });
  expect(await db.planGrant.findUnique({ where: { id: first.id } })).toMatchObject({
    revokedAt: expect.any(Date),
    revokedBy: STRIPE_SYSTEM_ACTOR_ID,
  });
  expect(await resolveCurrentPlan(userId)).toMatchObject({ plan: "FREE" });
  await deliver(update("trialing"));
  await deliver(update("canceled"));
  expect(await resolveCurrentPlan(userId)).toMatchObject({ plan: "FREE" });
  await deliver(update("active"));
  const deleted = stripeEvent("customer.subscription.deleted", {
    object: "subscription",
    ...subscription("canceled"),
  });
  await deliver(deleted);
  await deliver(deleted);
  expect(await db.billingCustomer.findUnique({ where: { userId } })).toMatchObject({
    subscriptionStatus: "canceled",
  });
  expect(await resolveCurrentPlan(userId)).toMatchObject({ plan: "FREE" });
  expect(await db.planGrant.count({ where: { source: "STRIPE", revokedAt: null } })).toBe(0);
  for (const action of ["PLAN_GRANTED", "PLAN_REVOKED"] as const) {
    expect(
      await db.platformAuditEvent.count({ where: { action, actorId: STRIPE_SYSTEM_ACTOR_ID } }),
    ).toBe(3);
  }
});

it("preserves an admin grant when Stripe access ends and keeps admin operations source-specific", async () => {
  const admin = await db.user.create({
    data: { name: "Admin fixture", email: "admin@example.test", platformRole: "ADMIN" },
  });
  await deliver(checkout());
  const adminGrant = await grantPlan(admin.id, userId, {
    plan: "PRO",
    reason: "Synthetic admin grant",
    endsAt: new Date(Date.now() + 86_400_000).toISOString(),
  });
  const adminBefore = await db.planGrant.findUniqueOrThrow({ where: { id: adminGrant.id } });
  const stripeGrant = await db.planGrant.findFirstOrThrow({ where: { userId, source: "STRIPE" } });
  await expect(revokePlan(admin.id, userId, stripeGrant.id)).rejects.toMatchObject({
    code: "CONFLICT",
  });
  const history = await getAdminUserGrants(userId, {});
  expect(history.data.grants.map(({ id }) => id)).toEqual([adminGrant.id]);
  expect(history.data.user.effectivePlan.plan).toBe("PRO");
  expect(history.data.user.effectivePlan.endsAt).toBeNull();
  expect((await getAccountBilling(userId)).plan.endsAt).toBeNull();
  const page = await getAdminUserGrantHistory(userId, { limit: 1 });
  expect(page.pagination.nextCursor).not.toBeNull();
  const secondPage = await getAdminUserGrantHistory(userId, {
    limit: 1,
    cursor: page.pagination.nextCursor!,
  });
  expect([...page.data.grants, ...secondPage.data.grants]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: adminGrant.id, source: "ADMIN_GRANT", active: true }),
      expect.objectContaining({ id: stripeGrant.id, source: "STRIPE", active: true }),
    ]),
  );
  expect(secondPage.pagination.nextCursor).toBeNull();
  await deliver(update("past_due"));
  expect((await getAccountBilling(userId)).plan.endsAt).toBe(adminGrant.endsAt);
  expect((await getAdminUserGrantHistory(userId, {})).data.user.effectivePlan.endsAt).toBe(
    adminGrant.endsAt,
  );
  expect(await db.planGrant.findUnique({ where: { id: adminGrant.id } })).toEqual(adminBefore);
  expect(await resolveCurrentPlan(userId)).toMatchObject({ plan: "PRO", grantId: adminGrant.id });
  await expect(revokePlan(admin.id, userId, stripeGrant.id)).rejects.toMatchObject({
    code: "CONFLICT",
  });
  expect(
    await db.platformAuditEvent.count({
      where: { action: "PLAN_REVOKED", grantId: stripeGrant.id, actorId: STRIPE_SYSTEM_ACTOR_ID },
    }),
  ).toBe(1);
  expect(
    await db.platformAuditEvent.count({
      where: { action: "PLAN_REVOKED", grantId: adminGrant.id },
    }),
  ).toBe(0);
});

it("records unmatched customer and user references and unhandled events without effects", async () => {
  await deliver(checkout(randomUUID()));
  await deliver(
    stripeEvent("customer.subscription.updated", {
      object: "subscription",
      ...subscription(),
      customer: "cus_unknown",
    }),
  );
  await deliver(stripeEvent("invoice.paid", {}));
  expect(await db.processedStripeEvent.count()).toBe(3);
  expect(await db.planGrant.count()).toBe(0);
  expect(await db.platformAuditEvent.count()).toBe(0);
  expect(stripe.retrieveSubscription).not.toHaveBeenCalled();
  expect(await db.billingCustomer.findUnique({ where: { userId } })).toMatchObject({
    stripeSubscriptionId: null,
  });
});

it("rolls back the event receipt on a provider failure and accepts the retried event", async () => {
  const event = checkout();
  stripe.retrieveSubscription.mockRejectedValueOnce(new Error("Synthetic provider detail"));
  const error = await post(stripeWebhookRequest(event));
  expect(error.status).toBe(503);
  expect(await error.text()).not.toContain("Synthetic provider detail");
  expect(await db.processedStripeEvent.count()).toBe(0);
  expect(await db.planGrant.count()).toBe(0);
  await deliver(event);
  expect(await db.processedStripeEvent.count()).toBe(1);
  expect(await db.planGrant.count()).toBe(1);
});
