import { ProjectIdParams, ProjectItem, UpdateProjectInput } from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getProject, updateProject } from "@/modules/projects";

const route = "/api/v1/workspaces/[id]/projects/[projectId]";

export const GET = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  response: ProjectItem,
  async handle({ principal, params }) {
    return { data: await getProject(principal, params.id, params.projectId) };
  },
});

export const PATCH = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  body: UpdateProjectInput,
  response: ProjectItem,
  async handle({ principal, params, body }) {
    return { data: await updateProject(principal, params.id, params.projectId, body) };
  },
});

export const { OPTIONS, POST, PUT, DELETE } = getRouteFallbackHandlers(route, "PATCH");
