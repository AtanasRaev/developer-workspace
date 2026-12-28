import { ChangeNameInput, WorkspaceDetail, WorkspaceIdParams } from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { requireWorkspaceMember } from "@/modules/workspaces/authorization";
import { renameTeamWorkspace } from "@/modules/workspaces/rename-team";
import { getWorkspaceDetail } from "@/modules/workspaces/queries";

const route = "/api/v1/workspaces/[id]";

export const GET = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  response: WorkspaceDetail,
  async handle({ principal, params }) {
    // The membership check gives the workspace ID for the query. A client value is never used.
    const access = await requireWorkspaceMember(principal, params.id);
    return { data: await getWorkspaceDetail(access) };
  },
});

export const PATCH = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  body: ChangeNameInput,
  response: WorkspaceDetail,
  async handle({ principal, params, body }) {
    return { data: await renameTeamWorkspace(principal, params.id, body.name) };
  },
});

export const { OPTIONS, POST, PUT, DELETE } = getRouteFallbackHandlers(route, "PATCH");
