import "server-only";
import Stripe from "stripe";
import type { EnabledBillingEnv } from "./config";

export const STRIPE_API_VERSION = "2025-12-15.clover";

export interface StripeSubscriptionSnapshot {
  id: string;
  customer: string;
  status: string;
  livemode: boolean;
  items: { data: { price: { id: string }; current_period_end: number }[] };
  metadata: { userId?: string };
}

/** An open subscription Checkout Session with the fields needed to decide whether to reuse it. */
export interface OpenCheckoutSession {
  url: string | null;
  livemode: boolean;
  clientReferenceId: string | null;
  successUrl: string | null;
  cancelUrl: string | null;
  /** Empty when Stripe reports more line items than it returned. */
  lineItems: { price: string | null; quantity: number | null }[];
}

export interface StripeBillingClient {
  createCustomer(
    params: Stripe.CustomerCreateParams,
    options: { idempotencyKey: string },
  ): Promise<Pick<Stripe.Customer, "id" | "livemode">>;
  createCheckoutSession(
    params: Stripe.Checkout.SessionCreateParams,
    options: { idempotencyKey: string },
  ): Promise<Pick<Stripe.Checkout.Session, "url" | "livemode">>;
  listOpenCheckoutSessions(customer: string): Promise<OpenCheckoutSession[]>;
  createPortalSession(
    params: Stripe.BillingPortal.SessionCreateParams,
    options: { idempotencyKey: string },
  ): Promise<Pick<Stripe.BillingPortal.Session, "url" | "livemode">>;
  retrieveSubscription(id: string): Promise<StripeSubscriptionSnapshot>;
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
    async listOpenCheckoutSessions(customer) {
      const sessions: OpenCheckoutSession[] = [];
      for await (const session of stripe.checkout.sessions.list({
        customer,
        status: "open",
        expand: ["data.line_items"],
      })) {
        if (session.mode !== "subscription") continue;
        const items = session.line_items;
        sessions.push({
          url: session.url,
          livemode: session.livemode,
          clientReferenceId: session.client_reference_id,
          successUrl: session.success_url,
          cancelUrl: session.cancel_url,
          lineItems:
            !items || items.has_more
              ? []
              : items.data.map((item) => ({
                  price: item.price?.id ?? null,
                  quantity: item.quantity ?? null,
                })),
        });
      }
      return sessions;
    },
    async createPortalSession(params, options) {
      const { url, livemode } = await stripe.billingPortal.sessions.create(params, options);
      return { url, livemode };
    },
    async retrieveSubscription(id) {
      const subscription = await stripe.subscriptions.retrieve(id);
      return {
        id: subscription.id,
        customer:
          typeof subscription.customer === "string"
            ? subscription.customer
            : subscription.customer.id,
        status: subscription.status,
        livemode: subscription.livemode,
        items: {
          data: subscription.items.data.map((item) => ({
            price: { id: item.price.id },
            current_period_end: item.current_period_end,
          })),
        },
        metadata: { userId: subscription.metadata.userId },
      };
    },
  };
}
