import { ProjectSearch, SearchProjectsInput, WorkspaceIdParams } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { searchProjects } from "@/modules/projects";

const route = "/api/v1/workspaces/[id]/projects/search";

export const POST = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: WorkspaceIdParams,
  body: SearchProjectsInput,
  response: ProjectSearch,
  async handle({ principal, params, body }) {
    return { data: await searchProjects(principal, params.id, body) };
  },
});

export const { GET, HEAD, OPTIONS, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "POST, OPTIONS",
);
