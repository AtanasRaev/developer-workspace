import "server-only";
import Stripe from "stripe";
import type { BillingEnv } from "@/lib/env/billing";

export const STRIPE_API_VERSION = "2025-12-15.clover";
export type EnabledBillingEnv = Extract<BillingEnv, { enabled: true }>;

export interface StripeBillingClient {
  createCustomer(
    params: Stripe.CustomerCreateParams,
    options: { idempotencyKey: string },
  ): Promise<Pick<Stripe.Customer, "id" | "livemode">>;
  createCheckoutSession(
    params: Stripe.Checkout.SessionCreateParams,
    options: { idempotencyKey: string },
  ): Promise<Pick<Stripe.Checkout.Session, "url" | "livemode">>;
  createPortalSession(
    params: Stripe.BillingPortal.SessionCreateParams,
    options: { idempotencyKey: string },
  ): Promise<Pick<Stripe.BillingPortal.Session, "url" | "livemode">>;
}

export function createStripeBillingClient(config: EnabledBillingEnv): StripeBillingClient {
  if (!/^(sk|rk)_test_/.test(config.STRIPE_SECRET_KEY)) {
    throw new Error("A Stripe test-mode API key is required.");
  }
  const stripe = new Stripe(config.STRIPE_SECRET_KEY, {
    // The SDK types describe its default API version. The billing interface uses fields present in the pinned version.
    // @ts-expect-error Stripe supports an explicit older API version at runtime.
    apiVersion: STRIPE_API_VERSION,
    telemetry: false,
    timeout: 8000,
    maxNetworkRetries: 1,
  });
  return {
    async createCustomer(params, options) {
      const { id, livemode } = await stripe.customers.create(params, options);
      return { id, livemode };
    },
    async createCheckoutSession(params, options) {
      const { url, livemode } = await stripe.checkout.sessions.create(params, options);
      return { url, livemode };
    },
    async createPortalSession(params, options) {
      const { url, livemode } = await stripe.billingPortal.sessions.create(params, options);
      return { url, livemode };
    },
  };
}
