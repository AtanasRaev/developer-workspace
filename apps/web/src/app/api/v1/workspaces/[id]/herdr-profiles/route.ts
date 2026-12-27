import {
  CreateHerdrProfile,
  HerdrProfile,
  HerdrProfileList,
  HerdrProfileQuery,
} from "@devws/contracts/herdr-profiles";
import { z } from "zod";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { listProfiles, createProfile } from "@/modules/herdr/profiles";
const route = "/api/v1/workspaces/[id]/herdr-profiles";
const params = z.object({ id: z.string() });
export const GET = apiHandler({
  route,
  auth: true,
  logRequest: false,
  params,
  readOnlySession: true,
  query: HerdrProfileQuery,
  response: HerdrProfileList,
  async handle({ principal, params, query }) {
    return { data: await listProfiles(principal, params.id, query) };
  },
});
export const POST = apiHandler({
  route,
  auth: true,
  logRequest: false,
  params,
  body: CreateHerdrProfile,
  response: HerdrProfile,
  successStatus: 201,
  async handle({ principal, params, body }) {
    return { data: await createProfile(principal, params.id, body) };
  },
});
export const { OPTIONS, PUT, PATCH, DELETE } = getRouteFallbackHandlers(route, "POST");
