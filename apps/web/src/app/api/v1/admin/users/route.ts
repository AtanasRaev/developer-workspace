import { AdminUserItem, ListAdminUsersQuery } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { listAdminUsers } from "@/modules/plans/admin";
import { readApiPlatformAdmin, authorizePlatformAdmin } from "@/modules/plans/authorization";

const route = "/api/v1/admin/users";

export const GET = apiHandler({
  route,
  auth: true,
  authenticateSession: readApiPlatformAdmin,
  query: ListAdminUsersQuery,
  response: AdminUserItem.array(),
  handle: ({ query }) => listAdminUsers(query),
});

export const { POST, PUT, PATCH, DELETE, OPTIONS } = getOnlyRouteHandlers(
  route,
  authorizePlatformAdmin,
);
