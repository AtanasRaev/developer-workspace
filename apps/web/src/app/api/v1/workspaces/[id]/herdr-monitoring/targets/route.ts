import { HerdrTargetOptions, HerdrTargetQuery } from "@devws/contracts/herdr-monitoring";
import { z } from "zod";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { listHerdrTargets } from "@/modules/herdr/associations";

const route = "/api/v1/workspaces/[id]/herdr-monitoring/targets";

export const GET = apiHandler({
  route,
  params: z.object({ id: z.string() }),
  query: HerdrTargetQuery,
  auth: true,
  readOnlySession: true,
  logRequest: false,
  response: HerdrTargetOptions,
  async handle({ principal, params, query }) {
    return { data: await listHerdrTargets(principal, params.id, query) };
  },
});

export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
