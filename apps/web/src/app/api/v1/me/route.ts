import { MeResponse } from "@devws/contracts";
import { apiHandler } from "@/lib/api/handler";
import { getMe } from "@/modules/identity/me";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";

export const GET = apiHandler({
  route: "/api/v1/me",
  auth: true,
  response: MeResponse,
  async handle({ principal }) {
    return { data: await getMe(principal) };
  },
});

// OPTIONS gets 204 and other methods get 405 METHOD_NOT_ALLOWED, with `Allow: GET, HEAD,
// OPTIONS`, before any session check or database use.
export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers("/api/v1/me");
