import { FinanceHistory, FinanceHistoryQuery, WorkspaceIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getFinanceHistory } from "@/modules/finance/finance-history";

const route = "/api/v1/workspaces/[id]/finance-history";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: WorkspaceIdParams,
  query: FinanceHistoryQuery,
  response: FinanceHistory,
  async handle({ principal, params, query }) {
    return { data: await getFinanceHistory(principal, params.id, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
