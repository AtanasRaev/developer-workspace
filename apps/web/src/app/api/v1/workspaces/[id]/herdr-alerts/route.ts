import { HerdrAlertsQuery, HerdrAlert } from "@devws/contracts/herdr-alerts";
import { z } from "zod";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { listAlerts } from "@/modules/herdr/alerts";

const route = "/api/v1/workspaces/[id]/herdr-alerts";
export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  logRequest: false,
  params: z.object({ id: z.string() }),
  query: HerdrAlertsQuery,
  response: HerdrAlert.array(),
  async handle({ principal, params, query }) {
    return listAlerts(principal, params.id, query);
  },
});
export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
