import { BillingSession } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { DEFAULT_MAX_BODY_BYTES } from "@/lib/api/mutation-body";
import { billingSessionResponse, createCheckoutSession } from "@/modules/billing/sessions";

const route = "/api/v1/account/billing/checkout";

export const POST = apiHandler({
  route,
  auth: true,
  maxBodyBytes: DEFAULT_MAX_BODY_BYTES,
  response: BillingSession,
  handle: ({ principal, requestId }) =>
    billingSessionResponse(requestId, () => createCheckoutSession(principal.userId, requestId)),
});

export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = getExplicitRouteFallbackHandlers(
  route,
  "POST, OPTIONS",
);
