import {
  HerdrMonitoring,
  HerdrMonitoringSummary,
  HerdrMonitoringQuery,
} from "@devws/contracts/herdr-monitoring";
import { z } from "zod";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getHerdrMonitoring, getHerdrMonitoringSummary } from "@/modules/herdr/monitoring";

const route = "/api/v1/workspaces/[id]/herdr-monitoring";

export const GET = apiHandler({
  route,
  params: z.object({ id: z.string() }),
  query: HerdrMonitoringQuery,
  auth: true,
  readOnlySession: true,
  logRequest: false,
  response: z.union([HerdrMonitoringSummary, HerdrMonitoring]),
  async handle({ principal, params, query }) {
    return {
      data:
        query.deviceLimit === undefined
          ? await getHerdrMonitoring(principal, params.id, query)
          : await getHerdrMonitoringSummary(principal, params.id, query.deviceLimit),
    };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
