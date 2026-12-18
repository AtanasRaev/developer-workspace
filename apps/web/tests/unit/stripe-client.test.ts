import Stripe from "stripe";
import { beforeEach, expect, it, vi } from "vitest";
import { createStripeBillingClient } from "@/modules/billing/stripe-client";

const sdk = vi.hoisted(() => ({
  customers: { create: vi.fn() },
  checkout: { sessions: { create: vi.fn(), list: vi.fn() } },
  billingPortal: { sessions: { create: vi.fn() } },
  subscriptions: { retrieve: vi.fn() },
}));
vi.mock("stripe", () => ({
  default: vi.fn(function StripeMock() {
    return sdk;
  }),
}));

const config = {
  enabled: true as const,
  STRIPE_SECRET_KEY: "sk_test_synthetic",
  STRIPE_WEBHOOK_SECRET: "whsec_synthetic",
  STRIPE_PRO_PRICE_ID: "price_synthetic",
};

beforeEach(() => vi.clearAllMocks());

it("creates the test-mode client with the pinned API version and projects provider responses", async () => {
  expect(Stripe).not.toHaveBeenCalled();
  const stripe = createStripeBillingClient(config);
  expect(Stripe).toHaveBeenCalledOnce();
  expect(Stripe).toHaveBeenCalledWith(
    config.STRIPE_SECRET_KEY,
    expect.objectContaining({
      apiVersion: "2025-12-15.clover",
      telemetry: false,
    }),
  );
  const options = { idempotencyKey: "synthetic-request" };
  const customerParams = { metadata: { userId: "synthetic-user" } };
  sdk.customers.create.mockResolvedValue({
    id: "cus_synthetic",
    livemode: false,
    email: "private@example.invalid",
  });
  expect(await stripe.createCustomer(customerParams, options)).toEqual({
    id: "cus_synthetic",
    livemode: false,
  });
  expect(sdk.customers.create).toHaveBeenCalledWith(customerParams, options);

  const checkoutParams = { mode: "subscription" as const, customer: "cus_synthetic" };
  sdk.checkout.sessions.create.mockResolvedValue({
    url: "https://checkout.example.invalid/session",
    livemode: false,
    metadata: { private: "synthetic" },
  });
  expect(await stripe.createCheckoutSession(checkoutParams, options)).toEqual({
    url: "https://checkout.example.invalid/session",
    livemode: false,
  });
  expect(sdk.checkout.sessions.create).toHaveBeenCalledWith(checkoutParams, options);

  const urls = {
    success_url: "https://app.example.invalid/app/settings?billing=success",
    cancel_url: "https://app.example.invalid/app/settings?billing=cancelled",
  };
  sdk.checkout.sessions.list.mockReturnValue([
    { mode: "payment", url: "https://checkout.example.invalid/other", livemode: false },
    {
      mode: "subscription",
      url: "https://checkout.example.invalid/session",
      livemode: false,
      client_reference_id: "user_synthetic",
      customer_email: "private@example.invalid",
      ...urls,
      line_items: { has_more: false, data: [{ price: { id: "price_synthetic" }, quantity: 1 }] },
    },
    {
      mode: "subscription",
      url: "https://checkout.example.invalid/truncated",
      livemode: false,
      client_reference_id: "user_synthetic",
      ...urls,
      line_items: { has_more: true, data: [{ price: { id: "price_synthetic" }, quantity: 1 }] },
    },
  ]);
  expect(await stripe.listOpenCheckoutSessions("cus_synthetic")).toEqual([
    {
      url: "https://checkout.example.invalid/session",
      livemode: false,
      clientReferenceId: "user_synthetic",
      successUrl: urls.success_url,
      cancelUrl: urls.cancel_url,
      lineItems: [{ price: "price_synthetic", quantity: 1 }],
    },
    {
      url: "https://checkout.example.invalid/truncated",
      livemode: false,
      clientReferenceId: "user_synthetic",
      successUrl: urls.success_url,
      cancelUrl: urls.cancel_url,
      lineItems: [],
    },
  ]);
  expect(sdk.checkout.sessions.list).toHaveBeenCalledWith({
    customer: "cus_synthetic",
    status: "open",
    expand: ["data.line_items"],
  });
  sdk.checkout.sessions.list.mockReturnValue([]);
  expect(await stripe.listOpenCheckoutSessions("cus_synthetic")).toEqual([]);

  const portalParams = { customer: "cus_synthetic" };
  sdk.billingPortal.sessions.create.mockResolvedValue({
    url: "https://portal.example.invalid/session",
    livemode: false,
    customer: "cus_synthetic",
  });
  expect(await stripe.createPortalSession(portalParams, options)).toEqual({
    url: "https://portal.example.invalid/session",
    livemode: false,
  });
  expect(sdk.billingPortal.sessions.create).toHaveBeenCalledWith(portalParams, options);

  sdk.subscriptions.retrieve.mockResolvedValue({
    id: "sub_synthetic",
    customer: { id: "cus_synthetic", email: "private@example.invalid" },
    status: "active",
    livemode: false,
    items: {
      data: [
        {
          price: { id: "price_synthetic", private: "synthetic" },
          current_period_end: 1_800_000_000,
        },
      ],
    },
    metadata: { userId: "synthetic-user", private: "synthetic" },
  });
  expect(await stripe.retrieveSubscription("sub_synthetic")).toEqual({
    id: "sub_synthetic",
    customer: "cus_synthetic",
    status: "active",
    livemode: false,
    items: { data: [{ price: { id: "price_synthetic" }, current_period_end: 1_800_000_000 }] },
    metadata: { userId: "synthetic-user" },
  });
  expect(sdk.subscriptions.retrieve).toHaveBeenCalledWith("sub_synthetic");
});

it.each(["sk_live_synthetic", "rk_live_synthetic", "pk_live_synthetic", "unknown"])(
  "rejects a key outside test mode before calling the SDK",
  (key) => {
    expect(() => createStripeBillingClient({ ...config, STRIPE_SECRET_KEY: key })).toThrow(
      "A Stripe test-mode API key is required.",
    );
    expect(Stripe).not.toHaveBeenCalled();
  },
);
