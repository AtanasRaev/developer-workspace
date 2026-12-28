import { DevelopmentCostReportQuery, WorkspaceIdParams } from "@devws/contracts";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { costReportCsv } from "@/modules/finance/csv";
import { getDevelopmentCostReport } from "@/modules/finance/development-cost-report";

const route = "/api/v1/workspaces/[id]/development-cost-report.csv";

export const GET = apiHandler({
  route,
  auth: true,
  params: WorkspaceIdParams,
  query: DevelopmentCostReportQuery,
  async handle({ principal, params, query }) {
    return costReportCsv(await getDevelopmentCostReport(principal, params.id, query));
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
