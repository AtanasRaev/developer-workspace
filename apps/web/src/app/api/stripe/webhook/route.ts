import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { receiveStripeWebhook } from "@/modules/billing/webhook";

const route = "/api/stripe/webhook";

export const POST = apiHandler({
  route,
  auth: false,
  originExempt: true,
  logRequest: false,
  async handle({ request }) {
    await receiveStripeWebhook(request);
    return new Response(null, { status: 200 });
  },
});

export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = getExplicitRouteFallbackHandlers(
  route,
  "POST, OPTIONS",
);
