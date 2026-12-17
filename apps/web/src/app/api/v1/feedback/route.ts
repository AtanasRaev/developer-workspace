import { CreateFeedbackInput, FEEDBACK_SUBMIT_MAX_BYTES, FeedbackItem } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { submitFeedback } from "@/modules/feedback/submit";

const route = "/api/v1/feedback";

export const POST = apiHandler({
  route,
  auth: true,
  body: CreateFeedbackInput,
  maxBodyBytes: FEEDBACK_SUBMIT_MAX_BYTES,
  response: FeedbackItem,
  successStatus: 201,
  handle: async ({ principal, body }) => ({ data: await submitFeedback(principal.userId, body) }),
});

export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = getExplicitRouteFallbackHandlers(
  route,
  "POST, OPTIONS",
);
