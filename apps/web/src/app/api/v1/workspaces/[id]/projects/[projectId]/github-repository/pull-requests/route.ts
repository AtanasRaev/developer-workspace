import { GitHubPullRequestPage, GitHubPullRequestQuery, ProjectIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { readGitHubPullRequests } from "@/modules/github-repositories";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/github-repository/pull-requests";

export const GET = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  query: GitHubPullRequestQuery,
  response: GitHubPullRequestPage,
  async handle({ principal, params, query }) {
    return { data: await readGitHubPullRequests(principal, params.id, params.projectId, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
