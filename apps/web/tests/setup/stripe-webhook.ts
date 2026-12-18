import { randomUUID } from "node:crypto";
import Stripe from "stripe";
import { BASE_URL } from "./auth-request";

export const stripeWebhookPath = "/api/stripe/webhook";

export function stripeEvent(
  type: string,
  object: unknown,
  id = `evt_${randomUUID().replaceAll("-", "")}`,
) {
  return {
    id,
    type,
    object: "event",
    api_version: "2025-12-15.clover",
    livemode: false,
    data: { object },
  };
}

export function signStripePayload(
  payload: string,
  secret = "whsec_synthetic",
  timestamp = Math.floor(Date.now() / 1000),
) {
  return Stripe.webhooks.generateTestHeaderString({ payload, secret, timestamp });
}

export function stripeWebhookRequest(
  event: ReturnType<typeof stripeEvent>,
  extraHeaders: Record<string, string> = {},
) {
  const body = JSON.stringify(event);
  return new Request(`${BASE_URL}${stripeWebhookPath}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "stripe-signature": signStripePayload(body),
      ...extraHeaders,
    },
    body,
  });
}
