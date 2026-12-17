import {
  AdminFeedbackDetail,
  FEEDBACK_UPDATE_MAX_BYTES,
  FeedbackParams,
  FeedbackUpdatedAt,
  UpdateFeedbackInput,
} from "@devws/contracts";
import { EXPECTED_FEEDBACK_UPDATED_AT_HEADER } from "@devws/contracts/feedback-values";
import { ApiError, validationError } from "@/lib/api/errors";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { updateFeedback } from "@/modules/feedback/admin";
import { getAdminFeedback } from "@/modules/feedback/queries";
import { authorizePlatformAdmin, readApiPlatformAdmin } from "@/modules/plans/authorization";

const route = "/api/v1/admin/feedback/[feedbackId]";

export const GET = apiHandler({
  route,
  auth: true,
  authenticateSession: readApiPlatformAdmin,
  params: FeedbackParams,
  response: AdminFeedbackDetail,
  handle: async ({ params }) => {
    const data = await getAdminFeedback(params.feedbackId);
    if (!data) throw new ApiError("NOT_FOUND");
    return { data };
  },
});

export const PATCH = apiHandler({
  route,
  auth: true,
  authenticateSession: readApiPlatformAdmin,
  params: FeedbackParams,
  body: UpdateFeedbackInput,
  maxBodyBytes: FEEDBACK_UPDATE_MAX_BYTES,
  response: AdminFeedbackDetail,
  handle: async ({ principal, params, body, request }) => {
    let expectedUpdatedAt: string | undefined;
    if (body.status !== undefined) {
      const expected = FeedbackUpdatedAt.safeParse(
        request.headers.get(EXPECTED_FEEDBACK_UPDATED_AT_HEADER),
      );
      if (!expected.success) throw validationError(expected.error.issues);
      expectedUpdatedAt = expected.data;
    }
    return {
      data: await updateFeedback(principal.userId, params.feedbackId, body, expectedUpdatedAt),
    };
  },
});

export const { POST, PUT, DELETE, OPTIONS } = getRouteFallbackHandlers(
  route,
  "PATCH",
  authorizePlatformAdmin,
);
