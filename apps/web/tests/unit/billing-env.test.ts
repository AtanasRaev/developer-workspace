import { afterEach, describe, expect, it, vi } from "vitest";
import { BillingEnvValidationError, parseBillingEnv } from "@/lib/env/billing";
import { register } from "@/instrumentation";

const testEnv = {
  STRIPE_SECRET_KEY: "sk_test_synthetic",
  STRIPE_WEBHOOK_SECRET: "whsec_synthetic",
  STRIPE_PRO_PRICE_ID: "price_synthetic",
};
const names = Object.keys(testEnv);
const livePrefixes = ["sk_live_", "rk_live_", "pk_live_"];

describe("billing environment", () => {
  it("disables billing when the variables are unset", () => {
    expect(parseBillingEnv({})).toEqual({ enabled: false });
  });

  it("enables billing when all three variables are set", () => {
    expect(parseBillingEnv(testEnv)).toEqual({ enabled: true, ...testEnv });
  });

  it.each(names)("disables billing when %s is missing or empty", (name) => {
    for (const value of [undefined, "", "  "]) {
      expect(parseBillingEnv({ ...testEnv, [name]: value })).toEqual({ enabled: false });
    }
  });

  it.each(names.flatMap((name) => livePrefixes.map((prefix) => [name, prefix] as const)))(
    "rejects %s with prefix %s, even when billing is incomplete",
    (name, prefix) => {
      const value = `${prefix}synthetic`;
      for (const source of [testEnv, {}]) {
        for (const key of [value, ` ${value}`]) {
          const invalid = { ...source, [name]: key };
          expect(() => parseBillingEnv(invalid)).toThrow(BillingEnvValidationError);
          expect(() => parseBillingEnv(invalid)).toThrow(
            new BillingEnvValidationError(`${name} must not contain a Stripe live-mode key.`),
          );
        }
      }
    },
  );
});

describe("billing startup validation", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("rejects a live key at Node.js server startup", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("NEXT_PHASE", undefined);
    vi.stubEnv("MAIL_TRANSPORT", "");
    vi.stubEnv("EMAIL_VERIFICATION_TRANSPORT", "resend");
    vi.stubEnv("EMAIL_VERIFICATION_FROM", "sender@example.invalid");
    vi.stubEnv("RESEND_API_KEY", "re_synthetic");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_synthetic");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", undefined);
    vi.stubEnv("STRIPE_PRO_PRICE_ID", undefined);
    await expect(register()).rejects.toThrow(
      "STRIPE_SECRET_KEY must not contain a Stripe live-mode key.",
    );
  });
});
