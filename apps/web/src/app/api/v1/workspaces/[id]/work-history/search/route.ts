import { WorkHistory, SearchWorkHistoryInput, WorkspaceIdParams } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { searchWorkHistory } from "@/modules/time-tracking/work-history";

const route = "/api/v1/workspaces/[id]/work-history/search";

export const POST = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: WorkspaceIdParams,
  body: SearchWorkHistoryInput,
  response: WorkHistory,
  async handle({ principal, params, body }) {
    return { data: await searchWorkHistory(principal, params.id, body) };
  },
});

export const { GET, HEAD, OPTIONS, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "POST, OPTIONS",
);
