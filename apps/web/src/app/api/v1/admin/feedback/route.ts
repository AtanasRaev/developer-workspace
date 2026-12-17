import { AdminFeedbackListItem, ListAdminFeedbackQuery } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { listAdminFeedback } from "@/modules/feedback/queries";
import { authorizePlatformAdmin, readApiPlatformAdmin } from "@/modules/plans/authorization";

const route = "/api/v1/admin/feedback";

export const GET = apiHandler({
  route,
  auth: true,
  authenticateSession: readApiPlatformAdmin,
  query: ListAdminFeedbackQuery,
  response: AdminFeedbackListItem.array(),
  handle: ({ query }) => listAdminFeedback(query),
});

export const { POST, PUT, PATCH, DELETE, OPTIONS } = getOnlyRouteHandlers(
  route,
  authorizePlatformAdmin,
);
