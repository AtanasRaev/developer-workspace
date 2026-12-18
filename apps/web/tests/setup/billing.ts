import { vi } from "vitest";
import {
  createStripeBillingClient,
  type OpenCheckoutSession,
  type StripeBillingClient,
} from "@/modules/billing/stripe-client";

export const checkoutUrl = "https://checkout.example.invalid/session";
export const portalUrl = "https://portal.example.invalid/session";

export function fakeCustomerId(userId: string) {
  return `cus_${userId}`;
}

export function fakeStripeClient() {
  return {
    createCustomer: vi.fn<StripeBillingClient["createCustomer"]>(async (params) => {
      const userId =
        params.metadata && typeof params.metadata === "object" ? params.metadata.userId : undefined;
      if (typeof userId !== "string") throw new Error("Missing synthetic customer owner.");
      return { id: fakeCustomerId(userId), livemode: false };
    }),
    createCheckoutSession: vi.fn<StripeBillingClient["createCheckoutSession"]>(async () => ({
      url: checkoutUrl,
      livemode: false,
    })),
    listOpenCheckoutSessions: vi.fn<StripeBillingClient["listOpenCheckoutSessions"]>(
      async () => [],
    ),
    createPortalSession: vi.fn<StripeBillingClient["createPortalSession"]>(async () => ({
      url: portalUrl,
      livemode: false,
    })),
    retrieveSubscription: vi.fn<StripeBillingClient["retrieveSubscription"]>(async () => {
      throw new Error("Configure the synthetic subscription for this test.");
    }),
  } satisfies StripeBillingClient;
}

/** An open session that matches what the checkout route would create for this user. */
export function openCheckoutSession(
  userId: string,
  origin: string,
  overrides: Partial<OpenCheckoutSession> = {},
): OpenCheckoutSession {
  return {
    url: checkoutUrl,
    livemode: false,
    clientReferenceId: userId,
    successUrl: `${origin}/app/settings?billing=success`,
    cancelUrl: `${origin}/app/settings?billing=cancelled`,
    lineItems: [{ price: "price_synthetic", quantity: 1 }],
    ...overrides,
  };
}

export function configureBillingTest(client = fakeStripeClient()) {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_synthetic");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_synthetic");
  vi.stubEnv("STRIPE_PRO_PRICE_ID", "price_synthetic");
  vi.mocked(createStripeBillingClient).mockReturnValue(client);
  return client;
}
