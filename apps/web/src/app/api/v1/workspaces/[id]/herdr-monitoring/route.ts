import { HerdrMonitoring, HerdrMonitoringQuery } from "@devws/contracts/herdr-monitoring";
import { z } from "zod";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getHerdrMonitoring } from "@/modules/herdr/monitoring";

const route = "/api/v1/workspaces/[id]/herdr-monitoring";

export const GET = apiHandler({
  route,
  params: z.object({ id: z.string() }),
  query: HerdrMonitoringQuery,
  auth: true,
  logRequest: false,
  response: HerdrMonitoring,
  async handle({ principal, params, query }) {
    return { data: await getHerdrMonitoring(principal, params.id, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
