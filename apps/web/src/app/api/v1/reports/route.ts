import { ReportReceipt } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { readReportRequest } from "@/modules/integrations/report-request";
import { receiveReport } from "@/modules/integrations/reports";

const route = "/api/v1/reports";

export const POST = apiHandler({
  route,
  auth: false,
  originExempt: true,
  logRequest: false,
  async handle({ request }) {
    const { target, report } = await readReportRequest(request);
    const outcome = await receiveReport(target, report);
    return Response.json(
      { data: ReportReceipt.parse({ outcome }) },
      { status: outcome === "accepted" ? 202 : 200 },
    );
  },
});

export const { GET, HEAD, OPTIONS, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "POST, OPTIONS",
);
