import { PlanGrantItem, PlanGrantParams } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { revokePlan } from "@/modules/plans/admin";
import { authenticatePlatformAdmin, authorizePlatformAdmin } from "@/modules/plans/authorization";

const route = "/api/v1/admin/users/[userId]/grants/[grantId]";

export const DELETE = apiHandler({
  route,
  auth: true,
  authenticateSession: authenticatePlatformAdmin,
  params: PlanGrantParams,
  maxBodyBytes: 0,
  response: PlanGrantItem,
  handle: async ({ principal, params }) => ({
    data: await revokePlan(principal.userId, params.userId, params.grantId),
  }),
});

export const { GET, HEAD, POST, PUT, PATCH, OPTIONS } = getExplicitRouteFallbackHandlers(
  route,
  "DELETE, OPTIONS",
  authorizePlatformAdmin,
);
