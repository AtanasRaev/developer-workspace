import { GitHubCommitPage, GitHubCommitQuery, ProjectIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { readGitHubCommits } from "@/modules/github-repositories";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/github-repository/commits";

export const GET = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  query: GitHubCommitQuery,
  response: GitHubCommitPage,
  async handle({ principal, params, query }) {
    return { data: await readGitHubCommits(principal, params.id, params.projectId, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
