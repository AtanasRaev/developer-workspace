import {
  CreateProjectInput,
  ListProjectsQuery,
  ProjectItem,
  ProjectListItem,
  WorkspaceIdParams,
} from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { createProject, listProjects } from "@/modules/projects";

const route = "/api/v1/workspaces/[id]/projects";

export const GET = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  query: ListProjectsQuery,
  response: ProjectListItem.array(),
  async handle({ principal, params, query }) {
    const { items, pagination } = await listProjects(principal, params.id, query);
    return { data: items, pagination };
  },
});

export const POST = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  body: CreateProjectInput,
  response: ProjectItem,
  successStatus: 201,
  async handle({ principal, params, body }) {
    return { data: await createProject(principal, params.id, body) };
  },
});

export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
