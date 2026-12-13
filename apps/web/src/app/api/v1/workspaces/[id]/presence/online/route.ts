import { OnlineTeamMembers, WorkspaceIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { listOnlineTeamMembers } from "@/modules/workspaces/presence";

const route = "/api/v1/workspaces/[id]/presence/online";

export const GET = apiHandler({
  route,
  auth: true,
  logRequest: false,
  refreshSession: false,
  params: WorkspaceIdParams,
  response: OnlineTeamMembers,
  async handle({ principal, params }) {
    return { data: await listOnlineTeamMembers(principal, params.id) };
  },
});

export const { OPTIONS, POST, PATCH, PUT, DELETE } = getOnlyRouteHandlers(route);
