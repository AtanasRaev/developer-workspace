import "server-only";
import Stripe from "stripe";
import { z } from "zod";
import { ApiError } from "@/lib/api/errors";
import { readBodyBytes } from "@/lib/api/mutation-body";
import { limitRequestsPerMinute } from "@/lib/api/rate-limit";
import { requireBillingConfig } from "./config";

export const STRIPE_WEBHOOK_MAX_BYTES = 1024 * 1024;
export const STRIPE_WEBHOOK_REQUESTS_PER_MINUTE = 600;

const eventSchema = z.object({
  id: z
    .string()
    .max(128)
    .regex(/^evt_[A-Za-z0-9_]+$/),
  type: z
    .string()
    .max(128)
    .regex(/^[a-z0-9_]+(?:\.[a-z0-9_]+)*$/),
  livemode: z.literal(false),
  data: z.object({ object: z.unknown() }),
});

export type StripeWebhookEvent = z.infer<typeof eventSchema>;

export async function readStripeWebhookRequest(request: Request) {
  const config = requireBillingConfig();
  // A fixed bucket bounds unauthenticated work and does not use caller-controlled IDs.
  await limitRequestsPerMinute("stripe:webhook:ingress", STRIPE_WEBHOOK_REQUESTS_PER_MINUTE);
  const signature = request.headers.get("stripe-signature");
  if (!signature || signature.length > 4096) throw new ApiError("VALIDATION_ERROR");
  const rawBody = await readBodyBytes(request, STRIPE_WEBHOOK_MAX_BYTES);
  try {
    // The library verifies the original bytes with its default tolerance before parsing JSON.
    const event = eventSchema.parse(
      Stripe.webhooks.constructEvent(Buffer.from(rawBody), signature, config.STRIPE_WEBHOOK_SECRET),
    );
    return { event, config };
  } catch {
    // Verification errors can include the signature header and payload.
    throw new ApiError("VALIDATION_ERROR");
  }
}
