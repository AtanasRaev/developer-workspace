import { AccountEmailVerificationInput, AccountEmailVerificationResult } from "@devws/contracts";
import { getExplicitRouteFallbackHandlers } from "@/lib/api/fallback";
import { apiHandler } from "@/lib/api/handler";
import {
  confirmEmailVerification,
  requestEmailVerification,
} from "@/modules/identity/email-verification";

const route = "/api/v1/account/email-verification";

export const POST = apiHandler({
  route,
  auth: true,
  body: AccountEmailVerificationInput,
  response: AccountEmailVerificationResult,
  async handle({ principal, body }) {
    if (body.action === "request") {
      await requestEmailVerification(principal);
      return { data: { status: "sent" } };
    }
    await confirmEmailVerification(principal, body.code);
    return { data: { status: "verified" } };
  },
});

export const { GET, HEAD, OPTIONS, PUT, PATCH, DELETE } = getExplicitRouteFallbackHandlers(
  route,
  "OPTIONS, POST",
);
