import { ListWorkspacesQuery, TeamMemberItem, WorkspaceIdParams } from "@devws/contracts";
import { z } from "zod";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { listTeamMembers } from "@/modules/workspaces/members";

const route = "/api/v1/workspaces/[id]/members";

export const GET = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  query: ListWorkspacesQuery,
  response: z.array(TeamMemberItem),
  async handle({ principal, params, query }) {
    const { items, pagination } = await listTeamMembers(principal, params.id, query);
    return { data: items, pagination };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
