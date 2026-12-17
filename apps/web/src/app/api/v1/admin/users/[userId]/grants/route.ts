import {
  AdminUserGrants,
  AdminUserParams,
  CreatePlanGrantInput,
  ListPlanGrantsQuery,
  PlanGrantItem,
} from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getAdminUserGrants, grantPlan } from "@/modules/plans/admin";
import { authenticatePlatformAdmin, authorizePlatformAdmin } from "@/modules/plans/authorization";

const route = "/api/v1/admin/users/[userId]/grants";

export const GET = apiHandler({
  route,
  auth: true,
  authenticateSession: authenticatePlatformAdmin,
  params: AdminUserParams,
  query: ListPlanGrantsQuery,
  response: AdminUserGrants,
  handle: ({ params, query }) => getAdminUserGrants(params.userId, query),
});

export const POST = apiHandler({
  route,
  auth: true,
  authenticateSession: authenticatePlatformAdmin,
  params: AdminUserParams,
  body: CreatePlanGrantInput,
  response: PlanGrantItem,
  handle: async ({ principal, params, body }) => ({
    data: await grantPlan(principal.userId, params.userId, body),
  }),
});

export const { PUT, PATCH, DELETE, OPTIONS } = getRouteFallbackHandlers(
  route,
  "POST",
  authorizePlatformAdmin,
);
