import { vi } from "vitest";
import {
  createStripeBillingClient,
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
    findOpenCheckoutSession: vi.fn<StripeBillingClient["findOpenCheckoutSession"]>(
      async () => null,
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

export function configureBillingTest(client = fakeStripeClient()) {
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_synthetic");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_synthetic");
  vi.stubEnv("STRIPE_PRO_PRICE_ID", "price_synthetic");
  vi.mocked(createStripeBillingClient).mockReturnValue(client);
  return client;
}
