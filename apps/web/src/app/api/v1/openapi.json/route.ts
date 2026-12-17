import { buildOpenApiDocument } from "@devws/contracts";
import { getAuthEnv } from "@/lib/env/server";
import { sessionCookieName } from "@/lib/security/session-cookie";
import { apiHandler } from "@/lib/api/handler";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";

export const GET = apiHandler({
  route: "/api/v1/openapi.json",
  auth: false,
  async handle() {
    return Response.json(buildOpenApiDocument(sessionCookieName(getAuthEnv().BETTER_AUTH_URL)));
  },
});

// OPTIONS gets 204 and other methods get 405 METHOD_NOT_ALLOWED, with `Allow: GET, HEAD,
// OPTIONS`, before any session check or database use.
export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers("/api/v1/openapi.json");
