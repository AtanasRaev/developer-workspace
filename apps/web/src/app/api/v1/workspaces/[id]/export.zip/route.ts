import { WorkspaceIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { downloadDataExport } from "@/modules/data-export";

const route = "/api/v1/workspaces/[id]/export.zip";

export const GET = apiHandler({
  route,
  auth: true,
  refreshSession: false,
  params: WorkspaceIdParams,
  handle({ request, principal, params }) {
    return downloadDataExport(request, principal, params.id);
  },
});

export const HEAD = GET;
export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
