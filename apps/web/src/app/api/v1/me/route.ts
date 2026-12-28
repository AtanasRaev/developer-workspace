import { ChangeNameInput, MeResponse } from "@devws/contracts";
import { getRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { changeDisplayName, getMe } from "@/modules/identity/me";

const route = "/api/v1/me";

export const GET = apiHandler({
  route,
  auth: true,
  response: MeResponse,
  async handle({ principal }) {
    return { data: await getMe(principal) };
  },
});

export const PATCH = apiHandler({
  route,
  auth: true,
  body: ChangeNameInput,
  response: MeResponse.shape.user,
  async handle({ principal, body }) {
    return { data: await changeDisplayName(principal, body.name) };
  },
});

export const { OPTIONS, POST, PUT, DELETE } = getRouteFallbackHandlers(route, "PATCH");
