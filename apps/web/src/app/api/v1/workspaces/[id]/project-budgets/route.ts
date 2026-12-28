import { ProjectBudgets, ProjectBudgetsQuery, WorkspaceIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getProjectBudgets } from "@/modules/finance/project-budgets";

const route = "/api/v1/workspaces/[id]/project-budgets";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: WorkspaceIdParams,
  query: ProjectBudgetsQuery,
  response: ProjectBudgets,
  async handle({ principal, params, query }) {
    return { data: await getProjectBudgets(principal, params.id, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
