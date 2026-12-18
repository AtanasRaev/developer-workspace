import { ReportStatusResult } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { readReportStatusRequest } from "@/modules/integrations/report-request";
import { syncReportStatus } from "@/modules/integrations/report-status";

const route = "/api/v1/reports/status";

export const POST = apiHandler({
  route,
  auth: false,
  originExempt: true,
  logRequest: false,
  response: ReportStatusResult,
  async handle({ request }) {
    const { target, ownerId, input } = await readReportStatusRequest(request);
    return { data: await syncReportStatus(target, ownerId, input) };
  },
});

export const { GET, HEAD, OPTIONS, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "POST, OPTIONS",
);
