import { ReadHerdrAlerts } from "@devws/contracts/herdr-alerts";
import { z } from "zod";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { readAlerts } from "@/modules/herdr/alerts";

const route = "/api/v1/workspaces/[id]/herdr-alerts/read";
export const PUT = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  logRequest: false,
  params: z.object({ id: z.string() }),
  body: ReadHerdrAlerts,
  response: ReadHerdrAlerts,
  async handle({ principal, params, body }) {
    await readAlerts(principal, params.id, body.through);
    return { data: body };
  },
});
export const { GET, HEAD, OPTIONS, POST, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, PUT",
);
