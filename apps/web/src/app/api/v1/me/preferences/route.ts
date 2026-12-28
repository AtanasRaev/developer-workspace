import { ChangePreferences, MeResponse } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { changePreferences } from "@/modules/identity/me";

const route = "/api/v1/me/preferences";

export const PATCH = apiHandler({
  route,
  auth: true,
  body: ChangePreferences,
  response: MeResponse.shape.preferences,
  async handle({ principal, body }) {
    return { data: await changePreferences(principal, body) };
  },
});

export const { GET, HEAD, OPTIONS, POST, PUT, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, PATCH",
);
