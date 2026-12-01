import { WorkspaceDetail, WorkspaceIdParams } from "@devws/contracts";
import { apiHandler } from "@/lib/api/handler";
import { requireWorkspaceMember } from "@/modules/workspaces/authorization";
import { getWorkspaceDetail } from "@/modules/workspaces/queries";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";

export const GET = apiHandler({
  route: "/api/v1/workspaces/[id]",
  auth: true,
  params: WorkspaceIdParams,
  response: WorkspaceDetail,
  async handle({ principal, params }) {
    // The membership check gives the workspace ID for the query. A client value is never used.
    const access = await requireWorkspaceMember(principal, params.id);
    return { data: await getWorkspaceDetail(access) };
  },
});

// OPTIONS gets 204 and other methods get 405 METHOD_NOT_ALLOWED, with `Allow: GET, HEAD,
// OPTIONS`, before any session check or database use.
export const { OPTIONS, POST, PUT, PATCH, DELETE } =
  getOnlyRouteHandlers("/api/v1/workspaces/[id]");
