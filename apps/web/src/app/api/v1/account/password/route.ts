import {
  ChangePasswordInput,
  PasswordChangeErrorResponse,
  PasswordChangeResult,
} from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import { changePassword } from "@/modules/identity/account-security";

const route = "/api/v1/account/password";

export const POST = apiHandler({
  route,
  auth: true,
  readOnlySession: true,
  logRequest: false,
  body: ChangePasswordInput,
  response: PasswordChangeResult,
  async handle({ principal, request, requestId, body }) {
    const result = await changePassword(principal, request.headers, body);
    if (typeof result !== "string") return result;
    const error = { code: result, message: "The password could not be changed.", requestId };
    return Response.json(PasswordChangeErrorResponse.parse({ error }), { status: 400 });
  },
});

export const { GET, HEAD, PUT, PATCH, DELETE, OPTIONS } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, POST",
);
