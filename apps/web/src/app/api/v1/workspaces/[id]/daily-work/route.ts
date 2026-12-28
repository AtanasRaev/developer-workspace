import { DailyWork, DailyWorkQuery, WorkspaceIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getDailyWork } from "@/modules/time-tracking/daily-work";

const route = "/api/v1/workspaces/[id]/daily-work";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: WorkspaceIdParams,
  query: DailyWorkQuery,
  response: DailyWork,
  async handle({ principal, params, query }) {
    return { data: await getDailyWork(principal, params.id, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
