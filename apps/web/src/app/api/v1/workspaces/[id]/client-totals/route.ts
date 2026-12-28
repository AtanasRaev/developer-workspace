import { ClientTotals, ClientTotalsQuery, WorkspaceIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getClientTotals } from "@/modules/finance/client-totals";

const route = "/api/v1/workspaces/[id]/client-totals";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: WorkspaceIdParams,
  query: ClientTotalsQuery,
  response: ClientTotals,
  async handle({ principal, params, query }) {
    return { data: await getClientTotals(principal, params.id, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
