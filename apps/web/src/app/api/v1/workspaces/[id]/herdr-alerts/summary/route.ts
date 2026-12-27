import { HerdrAlertSummary } from "@devws/contracts/herdr-alerts";
import { z } from "zod";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { alertSummary } from "@/modules/herdr/alerts";

const route = "/api/v1/workspaces/[id]/herdr-alerts/summary";
export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  logRequest: false,
  params: z.object({ id: z.string() }),
  response: HerdrAlertSummary,
  async handle({ principal, params }) {
    return { data: await alertSummary(principal, params.id) };
  },
});
export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
