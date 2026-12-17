import { OnboardingPreference } from "@devws/contracts";
import { ApiError } from "@/lib/api/errors";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { setOnboardingPreference } from "@/modules/onboarding";

const route = "/api/v1/account/onboarding";

export const PATCH = apiHandler({
  route,
  auth: true,
  body: OnboardingPreference,
  response: OnboardingPreference,
  async handle({ principal, body }) {
    if (principal.authMethod !== "session") throw new ApiError("FORBIDDEN");
    return { data: await setOnboardingPreference(principal, body.hidden) };
  },
});

export const { GET, HEAD, OPTIONS, POST, PUT, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, PATCH",
);
