import { afterEach, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { createStripeBillingClient } from "@/modules/billing/stripe-client";
import {
  billingSessionResponse,
  createCheckoutSession,
  createPortalSession,
} from "@/modules/billing/sessions";

vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));
vi.mock("@/modules/billing/stripe-client", () => ({ createStripeBillingClient: vi.fn() }));

afterEach(() => vi.unstubAllEnvs());

it.each([createCheckoutSession, createPortalSession])(
  "does not initialize the database or Stripe for an incomplete configuration",
  async (operation) => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_synthetic");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "");
    vi.stubEnv("STRIPE_PRO_PRICE_ID", "price_synthetic");
    const userId = "00000000-0000-4000-8000-000000000001";
    const requestId = "00000000-0000-4000-8000-000000000002";
    await expect(
      billingSessionResponse(requestId, () => operation(userId, requestId)),
    ).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      details: [{ path: [], code: "billing_not_configured" }],
    });
    expect(getDb).not.toHaveBeenCalled();
    expect(createStripeBillingClient).not.toHaveBeenCalled();
  },
);
