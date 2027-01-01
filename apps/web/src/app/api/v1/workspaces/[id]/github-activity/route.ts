import { GitHubActivity, GitHubActivityQuery } from "@devws/contracts";
import { z } from "zod";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { readGitHubActivity } from "@/modules/github-repositories/activity";

const route = "/api/v1/workspaces/[id]/github-activity";
export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  logRequest: false,
  params: z.object({ id: z.string() }),
  query: GitHubActivityQuery,
  response: GitHubActivity,
  async handle({ principal, params, query, request }) {
    return { data: await readGitHubActivity(principal, params.id, query, request.signal) };
  },
});
export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
