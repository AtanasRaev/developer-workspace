import { UninvoicedWork, UninvoicedWorkQuery, WorkspaceIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getUninvoicedWork } from "@/modules/finance/uninvoiced-work";

const route = "/api/v1/workspaces/[id]/uninvoiced-work";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  params: WorkspaceIdParams,
  query: UninvoicedWorkQuery,
  response: UninvoicedWork,
  async handle({ principal, params, query }) {
    return { data: await getUninvoicedWork(principal, params.id, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
