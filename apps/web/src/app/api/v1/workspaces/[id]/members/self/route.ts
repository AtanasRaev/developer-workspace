import { LeaveTeamInput, RemoveTeamMemberResult, WorkspaceIdParams } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { leaveTeam } from "@/modules/workspaces/members";

const route = "/api/v1/workspaces/[id]/members/self";

export const DELETE = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  body: LeaveTeamInput,
  response: RemoveTeamMemberResult,
  async handle({ principal, params, body }) {
    return { data: await leaveTeam(principal, params.id, body) };
  },
});

export const { GET, HEAD, OPTIONS, POST, PUT, PATCH } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, DELETE",
);
