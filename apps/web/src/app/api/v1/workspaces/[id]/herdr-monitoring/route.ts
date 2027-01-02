import {
  HerdrMonitoring,
  HerdrMonitoringSummary,
  HerdrMonitoringQuery,
  HerdrProjectMonitoring,
} from "@devws/contracts/herdr-monitoring";
import { z } from "zod";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import {
  getHerdrMonitoring,
  getHerdrMonitoringSummary,
  getHerdrProjectMonitoring,
} from "@/modules/herdr/monitoring";

const route = "/api/v1/workspaces/[id]/herdr-monitoring";

export const GET = apiHandler({
  route,
  params: z.object({ id: z.string() }),
  query: HerdrMonitoringQuery,
  auth: true,
  readOnlySession: true,
  logRequest: false,
  response: z.union([HerdrMonitoringSummary, HerdrMonitoring, HerdrProjectMonitoring]),
  async handle({ principal, params, query }) {
    if (query.projectId)
      return { data: await getHerdrProjectMonitoring(principal, params.id, query.projectId) };
    return {
      data:
        query.deviceLimit === undefined
          ? await getHerdrMonitoring(principal, params.id, query)
          : await getHerdrMonitoringSummary(principal, params.id, query.deviceLimit),
    };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
