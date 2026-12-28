import { HerdrHistory, HerdrHistoryQuery } from "@devws/contracts/herdr-history";
import { z } from "zod";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { readHistory } from "@/modules/herdr/history";

const route = "/api/v1/workspaces/[id]/herdr-history";
export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  logRequest: false,
  params: z.object({ id: z.string() }),
  query: HerdrHistoryQuery,
  response: HerdrHistory,
  async handle({ principal, params, query }) {
    return { data: await readHistory(principal, params.id, query) };
  },
});
export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
