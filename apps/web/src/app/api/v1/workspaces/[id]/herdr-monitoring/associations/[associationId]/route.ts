import { HerdrId } from "@devws/contracts/herdr-values";
import { z } from "zod";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { removeHerdrAssociation } from "@/modules/herdr/associations";

const route = "/api/v1/workspaces/[id]/herdr-monitoring/associations/[associationId]";

export const DELETE = apiHandler({
  route,
  params: z.object({ id: z.string(), associationId: HerdrId }),
  auth: true,
  logRequest: false,
  body: z.strictObject({}),
  response: z.object({ id: HerdrId }),
  async handle({ principal, params }) {
    return { data: await removeHerdrAssociation(principal, params.id, params.associationId) };
  },
});

export const { GET, HEAD, OPTIONS, POST, PUT, PATCH } = getExplicitRouteFallbackHandlers(
  route,
  "DELETE, OPTIONS",
);
