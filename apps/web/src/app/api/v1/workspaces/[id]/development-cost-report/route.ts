import {
  DevelopmentCostReport,
  DevelopmentCostReportQuery,
  WorkspaceIdParams,
} from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getDevelopmentCostReport } from "@/modules/finance/development-cost-report";

const route = "/api/v1/workspaces/[id]/development-cost-report";

export const GET = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  query: DevelopmentCostReportQuery,
  response: DevelopmentCostReport,
  async handle({ principal, params, query }) {
    return { data: await getDevelopmentCostReport(principal, params.id, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
