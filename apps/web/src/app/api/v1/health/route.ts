import { HealthResponse } from "@devws/contracts";
import { apiHandler } from "@/lib/api/handler";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";

// Liveness: the process runs. No database call and no environment access.
export const GET = apiHandler({
  route: "/api/v1/health",
  auth: false,
  response: HealthResponse,
  async handle() {
    return { data: { status: "ok" } };
  },
});

// OPTIONS gets 204 and other methods get 405 METHOD_NOT_ALLOWED, with `Allow: GET, HEAD,
// OPTIONS`, before any session check or database use.
export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers("/api/v1/health");
