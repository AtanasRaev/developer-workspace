import { GitHubFlow, GitHubFlowWrite, GitHubFlowResult, ProjectIdParams } from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { readFlow, writeFlow } from "@/modules/github-repositories/flow";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/github-repository/flow";
export const GET = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  readOnlySession: true,
  response: GitHubFlow,
  async handle({ principal, params }) {
    return { data: await readFlow(principal, params.id, params.projectId) };
  },
});
export const POST = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  readOnlySession: true,
  body: GitHubFlowWrite,
  maxBodyBytes: 512,
  response: GitHubFlowResult,
  async handle({ principal, params, body }) {
    return { data: await writeFlow(principal, params.id, params.projectId, body) };
  },
});
export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
