import { ListWorkspacesQuery, TeamOverviewItem, WorkspaceIdParams } from "@devws/contracts";
import { z } from "zod";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { listTeamOverview } from "@/modules/workspaces/team-overview";

const route = "/api/v1/workspaces/[id]/team-overview";

export const GET = apiHandler({
  route,
  auth: true,
  logRequest: false,
  refreshSession: false,
  params: WorkspaceIdParams,
  query: ListWorkspacesQuery,
  response: z.array(TeamOverviewItem),
  async handle({ principal, params, query }) {
    return listTeamOverview(principal, params.id, query);
  },
});

export const { OPTIONS, POST, PATCH, PUT, DELETE } = getOnlyRouteHandlers(route);
