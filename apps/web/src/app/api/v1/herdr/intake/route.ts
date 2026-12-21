import { HERDR_INTAKE_PATH, HERDR_MINIMUM_BASELINE_HEADER } from "@devws/contracts/herdr-values";
import { errorResponse } from "@/lib/api/errors";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { HerdrBaselineConflict, receiveHerdrSubmission } from "@/modules/herdr/intake";

export const POST = apiHandler({
  route: HERDR_INTAKE_PATH,
  auth: false,
  originExempt: true,
  logRequest: false,
  async handle({ request, requestId }) {
    try {
      await receiveHerdrSubmission(request);
      return new Response(null, { status: 204 });
    } catch (error) {
      if (!(error instanceof HerdrBaselineConflict)) throw error;
      const response = errorResponse("CONFLICT", requestId);
      response.headers.set(HERDR_MINIMUM_BASELINE_HEADER, error.minimumBaselineAt.toISOString());
      return response;
    }
  },
});

export const { GET, HEAD, OPTIONS, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  HERDR_INTAKE_PATH,
  "POST, OPTIONS",
);
