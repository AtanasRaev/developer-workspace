import {
  GitHubRepositoryResult,
  GitHubRepositoryState,
  GitHubRepositoryWrite,
  ProjectIdParams,
} from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { changeGitHubRepository, readGitHubRepository } from "@/modules/github-repositories";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/github-repository";

export const GET = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  response: GitHubRepositoryState,
  async handle({ principal, params }) {
    return { data: await readGitHubRepository(principal, params.id, params.projectId) };
  },
});

export const POST = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  body: GitHubRepositoryWrite,
  maxBodyBytes: 512,
  response: GitHubRepositoryResult,
  async handle({ principal, params, body }) {
    return { data: await changeGitHubRepository(principal, params.id, params.projectId, body) };
  },
});

export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
