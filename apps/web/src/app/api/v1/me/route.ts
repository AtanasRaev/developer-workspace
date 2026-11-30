import { MeResponse } from "@devws/contracts";
import { apiHandler } from "@/lib/api/handler";
import { getMe } from "@/modules/identity/me";

export const GET = apiHandler({
  route: "/api/v1/me",
  auth: true,
  response: MeResponse,
  async handle({ principal }) {
    return { data: await getMe(principal) };
  },
});
