import { HerdrSessionList, HerdrSessionQuery } from "@devws/contracts/herdr-profiles";
import { HerdrId } from "@devws/contracts/herdr-values";
import { z } from "zod";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { listProfileSessions } from "@/modules/herdr/profiles";
const route = "/api/v1/workspaces/[id]/herdr-profiles/[profileId]/sessions";
const params = z.object({ id: z.string(), profileId: HerdrId });
export const GET = apiHandler({
  route,
  auth: true,
  logRequest: false,
  params,
  readOnlySession: true,
  query: HerdrSessionQuery,
  response: HerdrSessionList,
  async handle({ principal, params, query }) {
    return { data: await listProfileSessions(principal, params.id, params.profileId, query.page) };
  },
});
export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers(route);
