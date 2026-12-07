import { GitHubIssuePage, GitHubIssueQuery, ProjectIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { readGitHubIssues } from "@/modules/github-repositories";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/github-repository/issues";

export const GET = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  query: GitHubIssueQuery,
  response: GitHubIssuePage,
  async handle({ principal, params, query }) {
    return { data: await readGitHubIssues(principal, params.id, params.projectId, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
