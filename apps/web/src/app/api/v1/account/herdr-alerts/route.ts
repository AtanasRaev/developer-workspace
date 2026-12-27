import { HerdrAlertPreferences, ChangeHerdrAlertPreferences } from "@devws/contracts/herdr-alerts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { alertPreferences } from "@/modules/herdr/alerts";

const route = "/api/v1/account/herdr-alerts";

export const GET = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  response: HerdrAlertPreferences,
  async handle({ principal }) {
    return { data: await alertPreferences(principal) };
  },
});
export const PATCH = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  body: ChangeHerdrAlertPreferences,
  response: HerdrAlertPreferences,
  async handle({ principal, body }) {
    return { data: await alertPreferences(principal, body) };
  },
});
export const { OPTIONS, POST, PUT, DELETE } = getRouteFallbackHandlers(route, "PATCH");
