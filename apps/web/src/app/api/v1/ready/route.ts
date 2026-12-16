import { ReadyResponse } from "@devws/contracts";
import { ApiError } from "@/lib/api/errors";
import { apiHandler } from "@/lib/api/handler";
import { getDb } from "@/lib/db";
import { getAuthEnv } from "@/lib/env/server";
import { getLogger, reduceLogArg } from "@/lib/logger";
import { checkReadiness } from "@/lib/readiness";
import { getOnlyRouteHandlers } from "@/lib/api/fallback";

// Readiness checks the database session time zone. A failure gives a generic 503.
export const GET = apiHandler({
  route: "/api/v1/ready",
  auth: false,
  response: ReadyResponse,
  async handle() {
    let ready = false;
    try {
      if (process.env.DEVWS_DEPLOYMENT === "production") getAuthEnv();
      ready = await checkReadiness(getDb());
    } catch (error) {
      // For example, a missing or invalid DATABASE_URL. Log the class name and safe code only.
      getLogger().error(
        { event: "readiness_failed", error: reduceLogArg(error) },
        "Readiness check failed",
      );
    }
    if (!ready) {
      throw new ApiError("SERVICE_UNAVAILABLE");
    }
    return { data: { status: "ready" } };
  },
});

// OPTIONS gets 204 and other methods get 405 METHOD_NOT_ALLOWED, with `Allow: GET, HEAD,
// OPTIONS`, before any session check or database use.
export const { OPTIONS, POST, PUT, PATCH, DELETE } = getOnlyRouteHandlers("/api/v1/ready");
