import { SharedWorkStatuses, WorkspaceIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { listSharedWorkStatuses } from "@/modules/workspaces/work-status";

const route = "/api/v1/workspaces/[id]/work-status/shared";

export const GET = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  response: SharedWorkStatuses,
  async handle({ principal, params }) {
    return { data: await listSharedWorkStatuses(principal, params.id) };
  },
});

export const { OPTIONS, POST, PATCH, PUT, DELETE } = getOnlyRouteHandlers(route);
