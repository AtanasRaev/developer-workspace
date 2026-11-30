import { HealthResponse } from "@devws/contracts";
import { apiHandler } from "@/lib/api/handler";

// Liveness: the process runs. No database call and no environment access.
export const GET = apiHandler({
  route: "/api/v1/health",
  auth: false,
  response: HealthResponse,
  async handle() {
    return { data: { status: "ok" } };
  },
});
