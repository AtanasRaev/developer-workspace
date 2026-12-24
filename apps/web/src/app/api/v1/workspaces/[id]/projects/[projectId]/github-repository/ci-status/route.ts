import { GitHubCiStatus, GitHubCiStatusQuery, ProjectIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { readGitHubCiStatus } from "@/modules/github-repositories";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/github-repository/ci-status";

export const GET = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  query: GitHubCiStatusQuery,
  response: GitHubCiStatus,
  async handle({ principal, params, query }) {
    return { data: await readGitHubCiStatus(principal, params.id, params.projectId, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
