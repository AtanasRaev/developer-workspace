import { ReadyResponse } from "@devws/contracts";
import { ApiError } from "@/lib/api/errors";
import { apiHandler } from "@/lib/api/handler";
import { getDb } from "@/lib/db";
import { getLogger, reduceLogArg } from "@/lib/logger";
import { checkReadiness } from "@/lib/readiness";

// Readiness: the database answers a bounded query. A failure gives a generic 503.
export const GET = apiHandler({
  route: "/api/v1/ready",
  auth: false,
  response: ReadyResponse,
  async handle() {
    let ready = false;
    try {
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
