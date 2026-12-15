import { HerdrLinkInput } from "@devws/contracts/herdr-monitoring";
import { HerdrId } from "@devws/contracts/herdr-values";
import { z } from "zod";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { createHerdrAssociation } from "@/modules/herdr/associations";

const route = "/api/v1/workspaces/[id]/herdr-monitoring/associations";

export const POST = apiHandler({
  route,
  params: z.object({ id: z.string() }),
  auth: true,
  logRequest: false,
  body: HerdrLinkInput,
  response: z.object({ id: HerdrId }),
  successStatus: 201,
  async handle({ principal, params, body }) {
    return { data: await createHerdrAssociation(principal, params.id, body) };
  },
});

export const { GET, HEAD, OPTIONS, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "POST, OPTIONS",
);
