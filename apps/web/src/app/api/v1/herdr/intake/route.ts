import { HERDR_INTAKE_PATH } from "@devws/contracts/herdr-values";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { receiveHerdrSubmission } from "@/modules/herdr/intake";

export const POST = apiHandler({
  route: HERDR_INTAKE_PATH,
  auth: false,
  originExempt: true,
  logRequest: false,
  async handle({ request }) {
    await receiveHerdrSubmission(request);
    return new Response(null, { status: 204 });
  },
});

export const { GET, HEAD, OPTIONS, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  HERDR_INTAKE_PATH,
  "POST, OPTIONS",
);
