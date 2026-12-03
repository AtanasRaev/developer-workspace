import { TimeSummary, TimeSummaryQuery, WorkspaceIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getTimeSummary } from "@/modules/time-tracking/summary";

const route = "/api/v1/workspaces/[id]/time-summary";

export const GET = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  query: TimeSummaryQuery,
  response: TimeSummary,
  async handle({ principal, params, query }) {
    return { data: await getTimeSummary(principal, params.id, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
