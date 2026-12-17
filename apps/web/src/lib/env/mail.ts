import { isAbsolute } from "node:path";
import { z } from "zod";

export const resendKey = z.string().regex(/^re_[A-Za-z0-9_-]+$/);
export const mailSender = z.email();

export class MailEnvValidationError extends Error {}

export function validateMailEnv(env: Readonly<Record<string, string | undefined>>): void {
  const production = env.DEVWS_DEPLOYMENT === "production" || env.VERCEL_ENV === "production";
  if (env.EMAIL_CAPTURE_DIR) {
    if (production || env.VERCEL || env.EMAIL_VERIFICATION_TRANSPORT) {
      throw new MailEnvValidationError(
        "EMAIL_CAPTURE_DIR requires a local deployment and no other mail transport.",
      );
    }
    if (!isAbsolute(env.EMAIL_CAPTURE_DIR))
      throw new MailEnvValidationError("EMAIL_CAPTURE_DIR must be absolute.");
  }
  if (production && env.EMAIL_VERIFICATION_TRANSPORT !== "resend") {
    throw new MailEnvValidationError("EMAIL_VERIFICATION_TRANSPORT must be resend in production.");
  }
  if (env.EMAIL_VERIFICATION_TRANSPORT === "resend") {
    if (!resendKey.safeParse(env.RESEND_API_KEY).success)
      throw new MailEnvValidationError("Invalid RESEND_API_KEY.");
    if (!mailSender.safeParse(env.EMAIL_VERIFICATION_FROM).success) {
      throw new MailEnvValidationError("Invalid EMAIL_VERIFICATION_FROM.");
    }
  }
}
