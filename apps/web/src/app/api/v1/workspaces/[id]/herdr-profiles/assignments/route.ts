import { HerdrAssignmentInput, HerdrAssignmentResults } from "@devws/contracts/herdr-profiles";
import { z } from "zod";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { changeAssignments } from "@/modules/herdr/profiles";
const route = "/api/v1/workspaces/[id]/herdr-profiles/assignments";
const params = z.object({ id: z.string() });
export const POST = apiHandler({
  route,
  auth: true,
  logRequest: false,
  params,
  body: HerdrAssignmentInput,
  response: HerdrAssignmentResults,
  async handle({ principal, params, body }) {
    return { data: await changeAssignments(principal, params.id, body) };
  },
});
export const { OPTIONS, GET, HEAD, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, POST",
);
