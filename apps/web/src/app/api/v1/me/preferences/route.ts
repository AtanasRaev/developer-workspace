import { ChangePreferences, MeResponse } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { getAuthEnv } from "@/lib/env/server";
import { appearanceCookie } from "@/lib/security/appearance-cookie";
import { changePreferences } from "@/modules/identity/me";

const route = "/api/v1/me/preferences";

export const PATCH = apiHandler({
  route,
  auth: true,
  body: ChangePreferences,
  response: MeResponse.shape.preferences,
  async handle({ principal, body }) {
    const data = await changePreferences(principal, body);
    return {
      data,
      setCookie: body.appearance
        ? appearanceCookie(getAuthEnv().BETTER_AUTH_URL, data.appearance)
        : undefined,
    };
  },
});

export const { GET, HEAD, OPTIONS, POST, PUT, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, PATCH",
);
