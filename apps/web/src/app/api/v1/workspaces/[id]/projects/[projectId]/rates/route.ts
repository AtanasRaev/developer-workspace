import {
  ListProjectRatesQuery,
  ProjectIdParams,
  ProjectItem,
  ProjectRateItem,
  SetProjectRateInput,
} from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { listProjectRates, setProjectRate } from "@/modules/projects";

const route = "/api/v1/workspaces/[id]/projects/[projectId]/rates";

export const GET = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  query: ListProjectRatesQuery,
  response: ProjectRateItem.array(),
  async handle({ principal, params, query }) {
    const { items, pagination } = await listProjectRates(
      principal,
      params.id,
      params.projectId,
      query,
    );
    return { data: items, pagination };
  },
});

export const POST = apiHandler({
  route,
  auth: true,
  params: ProjectIdParams,
  body: SetProjectRateInput,
  response: ProjectItem,
  async handle({ principal, params, body }) {
    return { data: await setProjectRate(principal, params.id, params.projectId, body) };
  },
});

export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
