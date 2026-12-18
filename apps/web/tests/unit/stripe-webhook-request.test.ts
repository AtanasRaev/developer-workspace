import Stripe from "stripe";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { limitRequestsPerMinute } from "@/lib/api/rate-limit";
import {
  readStripeWebhookRequest,
  STRIPE_WEBHOOK_MAX_BYTES,
  STRIPE_WEBHOOK_REQUESTS_PER_MINUTE,
} from "@/modules/billing/webhook-request";

vi.mock("@/lib/api/rate-limit", () => ({ limitRequestsPerMinute: vi.fn(async () => {}) }));

const secret = "whsec_synthetic";
const payload =
  '{ "id": "evt_signed", "type": "invoice.paid", "livemode": false, "data": { "object": { "description": "café" } } }';

function signature(
  body: string,
  timestamp = Math.floor(Date.now() / 1000),
  signingSecret = secret,
) {
  return Stripe.webhooks.generateTestHeaderString({
    payload: body,
    secret: signingSecret,
    timestamp,
  });
}

function request(body: string, header?: string, extraHeaders: Record<string, string> = {}) {
  return new Request("http://localhost:3000/api/stripe/webhook", {
    method: "POST",
    body,
    headers: { ...extraHeaders, ...(header ? { "stripe-signature": header } : {}) },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_synthetic");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", secret);
  vi.stubEnv("STRIPE_PRO_PRICE_ID", "price_synthetic");
});

afterEach(() => vi.unstubAllEnvs());

it("verifies the raw Stripe payload with the SDK before parsing", async () => {
  const { event } = await readStripeWebhookRequest(request(payload, signature(payload)));
  expect(event).toMatchObject({ id: "evt_signed", type: "invoice.paid", livemode: false });
  expect(limitRequestsPerMinute).toHaveBeenCalledWith(
    "stripe:webhook:ingress",
    STRIPE_WEBHOOK_REQUESTS_PER_MINUTE,
  );
});

it("rejects a modified body, an incorrect signature, a stale timestamp and an absent header", async () => {
  for (const invalid of [
    request(payload + " ", signature(payload)),
    request(payload, signature(payload, Math.floor(Date.now() / 1000), "whsec_other")),
    request(payload, signature(payload, Math.floor(Date.now() / 1000) - 600)),
    request(payload),
  ]) {
    await expect(readStripeWebhookRequest(invalid)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: undefined,
    });
  }
});

it("rejects an oversized body with or without a declared length", async () => {
  const body = "a".repeat(STRIPE_WEBHOOK_MAX_BYTES + 1);
  const headersList: Record<string, string>[] = [{ "content-length": String(body.length) }, {}];
  for (const headers of headersList) {
    await expect(
      readStripeWebhookRequest(request(body, signature(payload), headers)),
    ).rejects.toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
  }
});

it("fails closed when billing is disabled without reading or rate-limiting the request", async () => {
  vi.stubEnv("STRIPE_PRO_PRICE_ID", "");
  const incoming = request(payload, signature(payload));
  await expect(readStripeWebhookRequest(incoming)).rejects.toMatchObject({
    code: "SERVICE_UNAVAILABLE",
    details: [{ path: [], code: "billing_not_configured" }],
  });
  expect(incoming.bodyUsed).toBe(false);
  expect(limitRequestsPerMinute).not.toHaveBeenCalled();
});

it("rejects a signed live-mode event", async () => {
  const live = payload.replace('"livemode": false', '"livemode": true');
  await expect(readStripeWebhookRequest(request(live, signature(live)))).rejects.toMatchObject({
    code: "VALIDATION_ERROR",
  });
});
