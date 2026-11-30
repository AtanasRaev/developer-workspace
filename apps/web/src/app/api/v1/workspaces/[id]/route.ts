import { WorkspaceDetail, WorkspaceIdParams } from "@devws/contracts";
import { apiHandler } from "@/lib/api/handler";
import { requireWorkspaceMember } from "@/modules/workspaces/authorization";
import { getWorkspaceDetail } from "@/modules/workspaces/queries";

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
