import { z } from "zod";

export const BillingSession = z.object({ url: z.url({ protocol: /^https$/ }) });
export type BillingSession = z.infer<typeof BillingSession>;

export const BILLING_PROVIDER_ERROR_MESSAGE =
  "The billing provider could not complete the request.";

export const BillingProviderErrorResponse = z.object({
  error: z.object({
    code: z.literal("BILLING_PROVIDER_ERROR"),
    message: z.literal(BILLING_PROVIDER_ERROR_MESSAGE),
    requestId: z.uuid(),
  }),
});
