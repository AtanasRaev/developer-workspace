import {
  ProjectDetailItem,
  ProjectIdParams,
  ProjectItem,
  UpdateProjectInput,
} from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getProjectDetail, updateProject } from "@/modules/projects";

const route = "/api/v1/workspaces/[id]/projects/[projectId]";

export const GET = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  response: ProjectDetailItem,
  async handle({ principal, params }) {
    const { project } = await getProjectDetail(principal, params.id, params.projectId);
    return { data: project };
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
