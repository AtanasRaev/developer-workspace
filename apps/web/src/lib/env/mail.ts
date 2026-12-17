import { z } from "zod";

export const resendKey = z.string().regex(/^re_[A-Za-z0-9_-]+$/);
export const mailSender = z.email();

export class MailEnvValidationError extends Error {}

export function validateMailEnv(env: Readonly<Record<string, string | undefined>>): void {
  if (env.MAIL_TRANSPORT === "capture") {
    const host = URL.parse(env.BETTER_AUTH_URL ?? "")?.hostname;
    if (
      !host ||
      !["localhost", "127.0.0.1", "[::1]"].includes(host) ||
      (env.TRUSTED_PROXY_HOPS ?? "0") !== "0" ||
      env.AUTH_TRUSTED_PROXY === "vercel" ||
      env.VERCEL ||
      env.VERCEL_ENV ||
      env.DEVWS_DEPLOYMENT === "production" ||
      env.EMAIL_VERIFICATION_TRANSPORT
    ) {
      throw new MailEnvValidationError(
        "MAIL_TRANSPORT=capture requires a loopback origin, zero trusted proxy hops, and local mode.",
      );
    }
    return;
  }
  if (env.MAIL_TRANSPORT || env.EMAIL_VERIFICATION_TRANSPORT !== "resend") {
    throw new MailEnvValidationError("EMAIL_VERIFICATION_TRANSPORT must be resend.");
  }
  if (!resendKey.safeParse(env.RESEND_API_KEY).success)
    throw new MailEnvValidationError("Invalid RESEND_API_KEY.");
  if (!mailSender.safeParse(env.EMAIL_VERIFICATION_FROM).success) {
    throw new MailEnvValidationError("Invalid EMAIL_VERIFICATION_FROM.");
  }
}
