import { ProjectFigures, ProjectFiguresQuery, WorkspaceIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getProjectFigures } from "@/modules/time-tracking/project-figures";

const route = "/api/v1/workspaces/[id]/project-figures";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: WorkspaceIdParams,
  query: ProjectFiguresQuery,
  repeatableQueryKey: "projectId",
  response: ProjectFigures,
  async handle({ principal, params, query }) {
    return { data: await getProjectFigures(principal, params.id, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
