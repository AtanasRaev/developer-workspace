import { RevokedSessions } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { DEFAULT_MAX_BODY_BYTES } from "@/lib/api/mutation-body";
import { revokeOtherSessions } from "@/modules/identity/account-security";

const route = "/api/v1/account/sessions/revoke-others";

export const POST = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  logRequest: false,
  maxBodyBytes: DEFAULT_MAX_BODY_BYTES,
  response: RevokedSessions,
  async handle({ principal, request }) {
    return { data: await revokeOtherSessions(principal, request.headers) };
  },
});

export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, POST",
);
