import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { BILLING_PROVIDER_ERROR_MESSAGE, BillingProviderErrorResponse } from "@devws/contracts";
import { POST as checkout } from "@/app/api/v1/account/billing/checkout/route";
import { POST as portal } from "@/app/api/v1/account/billing/portal/route";
import { getDb } from "@/lib/db";
import { getAccountBilling } from "@/modules/billing/account";
import { BILLING_REQUESTS_PER_MINUTE } from "@/modules/billing/sessions";
import {
  createStripeBillingClient,
  type OpenCheckoutSession,
} from "@/modules/billing/stripe-client";
import { apiRequest, type ApiRequestOptions } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import {
  checkoutUrl,
  configureBillingTest,
  fakeCustomerId,
  openCheckoutSession,
  portalUrl,
} from "../setup/billing";
import { captureLogs } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, type TestUser } from "../setup/users";

const db = getDb();
const checkoutPath = "/account/billing/checkout";
const portalPath = "/account/billing/portal";
const routes = [
  [checkoutPath, checkout],
  [portalPath, portal],
] as const;
let user: TestUser;
let stripe: ReturnType<typeof configureBillingTest>;

beforeEach(async () => {
  await resetTestDatabase(db);
  vi.mocked(createStripeBillingClient).mockClear();
  stripe = configureBillingTest();
  user = await createSignedInUser(db, "billing@example.test");
});

afterEach(() => vi.unstubAllEnvs());
afterAll(() => db.$disconnect());

function send(path: string, handler: typeof checkout, options: ApiRequestOptions = {}) {
  return apiRequest(handler, path, {
    method: "POST",
    cookie: user.cookie,
    headers: { origin: BASE_URL },
    ...options,
  });
}

async function saveCustomer(account = user) {
  return db.billingCustomer.create({
    data: { userId: account.userId, stripeCustomerId: fakeCustomerId(account.userId) },
  });
}

async function expectError(response: Response, status: number, code: string, detail?: string) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toMatchObject({
    error: {
      code,
      requestId: response.headers.get("x-request-id"),
      ...(detail ? { details: [{ path: [], code: detail }] } : {}),
    },
  });
}

it("reads the account's effective grant source and saved subscription without sending a Stripe request", async () => {
  expect(await getAccountBilling(user.userId)).toEqual({
    enabled: true,
    plan: { plan: "FREE", grantId: null, endsAt: null },
    source: null,
    hasCustomer: false,
    subscription: null,
  });
  await saveCustomer();
  expect(await getAccountBilling(user.userId)).toMatchObject({
    hasCustomer: true,
    subscription: null,
  });
  const periodEnd = new Date("2027-01-15T12:30:00Z");
  await db.billingCustomer.update({
    where: { userId: user.userId },
    data: {
      stripeSubscriptionId: "sub_fixture",
      subscriptionStatus: "trialing",
      currentPeriodEnd: periodEnd,
    },
  });
  const grant = await db.planGrant.create({
    data: {
      userId: user.userId,
      plan: "PRO",
      source: "STRIPE",
      startsAt: new Date(Date.now() - 60_000),
      grantedBy: user.userId,
      reason: "Synthetic grant",
    },
  });
  const summary = {
    enabled: true,
    plan: { plan: "PRO", grantId: grant.id, endsAt: null },
    source: "STRIPE",
    hasCustomer: true,
    subscription: { status: "trialing", currentPeriodEnd: periodEnd.toISOString() },
  };
  expect(await getAccountBilling(user.userId)).toEqual(summary);
  vi.stubEnv("STRIPE_SECRET_KEY", "");
  expect(await getAccountBilling(user.userId)).toEqual({ ...summary, enabled: false });
  expect(createStripeBillingClient).not.toHaveBeenCalled();
});

it.each(routes)("%s fails closed when billing is disabled", async (path, handler) => {
  for (const name of ["STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PRO_PRICE_ID"]) {
    configureBillingTest(stripe);
    vi.stubEnv(name, "");
    await expectError(
      await send(path, handler),
      503,
      "SERVICE_UNAVAILABLE",
      "billing_not_configured",
    );
  }
  expect(createStripeBillingClient).not.toHaveBeenCalled();
  expect(await db.billingCustomer.count()).toBe(0);
});

it.each(routes)(
  "%s requires a session and the configured Origin before calling Stripe",
  async (path, handler) => {
    await expectError(await send(path, handler, { cookie: undefined }), 401, "UNAUTHENTICATED");
    await expectError(await send(path, handler, { headers: {} }), 403, "FORBIDDEN");
    await expectError(
      await send(path, handler, { headers: { origin: "https://example.invalid" } }),
      403,
      "FORBIDDEN",
    );
    expect(createStripeBillingClient).not.toHaveBeenCalled();
    expect(await db.billingCustomer.count()).toBe(0);
  },
);

it.each(["ADMIN_GRANT", "STRIPE"] as const)(
  "refuses Checkout when %s already gives Pro",
  async (source) => {
    await db.planGrant.create({
      data: {
        userId: user.userId,
        grantedBy: user.userId,
        plan: "PRO",
        source,
        startsAt: new Date(Date.now() - 60_000),
        reason: "Synthetic plan grant",
      },
    });
    await expectError(await send(checkoutPath, checkout), 409, "CONFLICT", "already_pro");
    expect(createStripeBillingClient).not.toHaveBeenCalled();
    expect(await db.billingCustomer.count()).toBe(0);
  },
);

it("creates the caller's customer, uses configured URLs and reuses the saved customer on retry", async () => {
  const other = await createSignedInUser(db, "other-billing@example.test");
  const requestId = randomUUID();
  const headers = {
    origin: BASE_URL,
    host: "untrusted.example.invalid",
    "x-forwarded-host": "untrusted.example.invalid",
    "x-forwarded-proto": "https",
    "x-request-id": requestId,
    "content-type": "application/json",
  };
  const body = JSON.stringify({
    userId: other.userId,
    price: "price_other",
    returnUrl: "https://untrusted.example.invalid",
  });
  const response = await send(checkoutPath, checkout, { headers, body });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ data: { url: checkoutUrl } });
  expect(await db.billingCustomer.findMany()).toEqual([
    {
      userId: user.userId,
      stripeCustomerId: fakeCustomerId(user.userId),
      stripeSubscriptionId: null,
      subscriptionStatus: null,
      currentPeriodEnd: null,
    },
  ]);
  expect(stripe.createCustomer).toHaveBeenCalledWith(
    { metadata: { userId: user.userId } },
    {
      idempotencyKey: `devws-customer:${user.userId}`,
    },
  );
  const sessionParams = {
    mode: "subscription",
    customer: fakeCustomerId(user.userId),
    line_items: [{ price: "price_synthetic", quantity: 1 }],
    client_reference_id: user.userId,
    metadata: { userId: user.userId },
    subscription_data: { metadata: { userId: user.userId } },
    success_url: `${BASE_URL}/app/settings?billing=success`,
    cancel_url: `${BASE_URL}/app/settings?billing=cancelled`,
  };
  const sessionOptions = { idempotencyKey: `devws-checkout:${user.userId}:${requestId}` };
  expect(stripe.createCheckoutSession).toHaveBeenCalledWith(sessionParams, sessionOptions);
  stripe.listOpenCheckoutSessions.mockResolvedValue([openCheckoutSession(user.userId, BASE_URL)]);
  const retry = await send(checkoutPath, checkout, { headers, body });
  expect(retry.status).toBe(200);
  expect(await retry.json()).toEqual({ data: { url: checkoutUrl } });
  expect(stripe.createCustomer).toHaveBeenCalledOnce();
  expect(stripe.createCheckoutSession).toHaveBeenCalledOnce();
  expect(stripe.listOpenCheckoutSessions).toHaveBeenCalledWith(fakeCustomerId(user.userId));
  expect(stripe.createCheckoutSession).toHaveBeenLastCalledWith(sessionParams, sessionOptions);
});

it.each([
  ["an older Pro price", { lineItems: [{ price: "price_previous", quantity: 1 }] }],
  ["a different quantity", { lineItems: [{ price: "price_synthetic", quantity: 2 }] }],
  [
    "extra line items",
    {
      lineItems: [
        { price: "price_synthetic", quantity: 1 },
        { price: "price_addon", quantity: 1 },
      ],
    },
  ],
  ["unknown line items", { lineItems: [] }],
  [
    "a previous app origin",
    {
      successUrl: "https://previous.example.invalid/app/settings?billing=success",
      cancelUrl: "https://previous.example.invalid/app/settings?billing=cancelled",
    },
  ],
  ["a different cancel URL", { cancelUrl: `${BASE_URL}/app/settings?billing=other` }],
  ["another account", { clientReferenceId: randomUUID() }],
] satisfies [string, Partial<OpenCheckoutSession>][])(
  "creates a new session instead of reusing one with %s",
  async (_, overrides) => {
    await saveCustomer();
    const stale = "https://checkout.example.invalid/stale";
    stripe.listOpenCheckoutSessions.mockResolvedValue([
      openCheckoutSession(user.userId, BASE_URL, { url: stale, ...overrides }),
    ]);
    const response = await send(checkoutPath, checkout);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { url: checkoutUrl } });
    expect(stripe.createCheckoutSession).toHaveBeenCalledOnce();
    expect(stripe.createCheckoutSession).toHaveBeenCalledWith(
      expect.objectContaining({
        line_items: [{ price: "price_synthetic", quantity: 1 }],
        success_url: `${BASE_URL}/app/settings?billing=success`,
        cancel_url: `${BASE_URL}/app/settings?billing=cancelled`,
      }),
      expect.any(Object),
    );
  },
);

it("reuses the matching session when an incompatible one is listed first", async () => {
  await saveCustomer();
  const current = "https://checkout.example.invalid/current";
  stripe.listOpenCheckoutSessions.mockResolvedValue([
    openCheckoutSession(user.userId, BASE_URL, {
      url: "https://checkout.example.invalid/stale",
      lineItems: [{ price: "price_previous", quantity: 1 }],
    }),
    openCheckoutSession(user.userId, BASE_URL, { url: current }),
  ]);
  const response = await send(checkoutPath, checkout);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ data: { url: current } });
  expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
});

it("uses the existing customer when a separate checkout attempt starts", async () => {
  const customer = await saveCustomer();
  expect((await send(checkoutPath, checkout)).status).toBe(200);
  expect(stripe.createCustomer).not.toHaveBeenCalled();
  expect(stripe.createCheckoutSession).toHaveBeenCalledWith(
    expect.objectContaining({ customer: customer.stripeCustomerId }),
    expect.any(Object),
  );
});

it("re-reads the winning customer and reuses one open session for simultaneous requests", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let count = 0;
  stripe.createCustomer.mockImplementation(async () => {
    const id = `cus_race_${++count}`;
    await gate;
    return { id, livemode: false };
  });
  let releaseCheckout!: () => void;
  const checkoutGate = new Promise<void>((resolve) => {
    releaseCheckout = resolve;
  });
  stripe.createCheckoutSession.mockImplementation(async () => {
    await checkoutGate;
    stripe.listOpenCheckoutSessions.mockResolvedValue([openCheckoutSession(user.userId, BASE_URL)]);
    return { url: checkoutUrl, livemode: false };
  });
  const pending = [send(checkoutPath, checkout), send(checkoutPath, checkout)] as const;
  let results: [Response, Response];
  try {
    await vi.waitFor(() => expect(stripe.createCustomer).toHaveBeenCalledTimes(2), {
      timeout: 10_000,
    });
    release();
    await vi.waitFor(
      async () => {
        expect(stripe.createCheckoutSession).toHaveBeenCalledOnce();
        const [lock] = await db.$queryRaw<[{ waiting: boolean }]>`
        SELECT EXISTS (SELECT FROM pg_locks WHERE locktype = 'advisory' AND NOT granted) AS waiting
      `;
        expect(lock.waiting).toBe(true);
        expect(stripe.listOpenCheckoutSessions).toHaveBeenCalledOnce();
      },
      { timeout: 10_000 },
    );
  } finally {
    release();
    releaseCheckout();
    results = await Promise.all(pending);
  }
  expect(results[0].headers.get("x-request-id")).not.toBe(results[1].headers.get("x-request-id"));
  for (const result of results) {
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ data: { url: checkoutUrl } });
  }
  const saved = await db.billingCustomer.findUniqueOrThrow({ where: { userId: user.userId } });
  expect(await db.billingCustomer.count()).toBe(1);
  expect(stripe.createCustomer.mock.calls.map(([, options]) => options.idempotencyKey)).toEqual([
    `devws-customer:${user.userId}`,
    `devws-customer:${user.userId}`,
  ]);
  expect(stripe.createCheckoutSession.mock.calls.map(([params]) => params.customer)).toEqual([
    saved.stripeCustomerId,
  ]);
  expect(stripe.listOpenCheckoutSessions.mock.calls).toEqual([
    [saved.stripeCustomerId],
    [saved.stripeCustomerId],
  ]);
});

it("opens the portal only for the signed-in account's own customer", async () => {
  const other = await createSignedInUser(db, "portal-other@example.test");
  await saveCustomer(other);
  await expectError(await send(portalPath, portal), 404, "NOT_FOUND");
  expect(createStripeBillingClient).not.toHaveBeenCalled();
  await saveCustomer();
  const requestId = randomUUID();
  const response = await send(portalPath, portal, {
    headers: { origin: BASE_URL, "x-request-id": requestId, host: "untrusted.example.invalid" },
    body: JSON.stringify({ customer: fakeCustomerId(other.userId) }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ data: { url: portalUrl } });
  expect(stripe.createPortalSession).toHaveBeenCalledWith(
    { customer: fakeCustomerId(user.userId), return_url: `${BASE_URL}/app/settings` },
    {
      idempotencyKey: `devws-portal:${user.userId}:${requestId}`,
    },
  );
});

it.each([
  "createCustomer",
  "listOpenCheckoutSessions",
  "createCheckoutSession",
  "createPortalSession",
] as const)("maps a Stripe %s failure to a fixed 502 without leaking data", async (method) => {
  if (method !== "createCustomer") await saveCustomer();
  const sensitive = "synthetic private@example.invalid sk_test_private cus_private";
  stripe[method].mockRejectedValue(Object.assign(new Error(sensitive), { raw: { sensitive } }));
  const logs = captureLogs();
  try {
    const response =
      method === "createPortalSession"
        ? await send(portalPath, portal)
        : await send(checkoutPath, checkout);
    expect(response.status).toBe(502);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const raw = await response.text();
    const body = JSON.parse(raw);
    expect(BillingProviderErrorResponse.parse(body)).toEqual(body);
    expect(body).toEqual({
      error: {
        code: "BILLING_PROVIDER_ERROR",
        message: BILLING_PROVIDER_ERROR_MESSAGE,
        requestId: response.headers.get("x-request-id"),
      },
    });
    const output = raw + logs.text();
    for (const value of ["private@example.invalid", "sk_test_private", "cus_private"])
      expect(output).not.toContain(value);
  } finally {
    logs.restore();
  }
});

it("returns a safe error instead of a session URL from live mode or a missing URL", async () => {
  stripe.createCustomer.mockResolvedValueOnce({ id: "cus_live_synthetic", livemode: true });
  await expectError(await send(checkoutPath, checkout), 502, "BILLING_PROVIDER_ERROR");
  expect(await db.billingCustomer.count()).toBe(0);
  expect(stripe.createCheckoutSession).not.toHaveBeenCalled();
  await saveCustomer();
  stripe.createCheckoutSession.mockResolvedValueOnce({ url: checkoutUrl, livemode: true });
  await expectError(await send(checkoutPath, checkout), 502, "BILLING_PROVIDER_ERROR");
  stripe.createCheckoutSession.mockResolvedValueOnce({ url: null, livemode: false });
  await expectError(await send(checkoutPath, checkout), 502, "BILLING_PROVIDER_ERROR");
  stripe.createPortalSession.mockResolvedValueOnce({ url: portalUrl, livemode: true });
  await expectError(await send(portalPath, portal), 502, "BILLING_PROVIDER_ERROR");
});

it.each(routes)("%s enforces the per-account request limit", async (path, handler) => {
  await saveCustomer();
  for (let count = 0; count < BILLING_REQUESTS_PER_MINUTE; count++) {
    expect((await send(path, handler)).status).toBe(200);
  }
  await expectError(await send(path, handler), 429, "RATE_LIMITED");
  const other = await createSignedInUser(db, "billing-rate-other@example.test");
  await saveCustomer(other);
  expect((await send(path, handler, { cookie: other.cookie })).status).toBe(200);
});
