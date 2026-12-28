import { WorkHistory, WorkHistoryQuery, WorkspaceIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getWorkHistory } from "@/modules/time-tracking/work-history";

const route = "/api/v1/workspaces/[id]/work-history";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: WorkspaceIdParams,
  query: WorkHistoryQuery,
  response: WorkHistory,
  async handle({ principal, params, query }) {
    return { data: await getWorkHistory(principal, params.id, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
