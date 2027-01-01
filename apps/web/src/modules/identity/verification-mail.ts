import "server-only";
import { validateMailEnv } from "@/lib/env/mail";
import { ApiError } from "@/lib/api/errors";
import { captureDirectory, captureMail, type MailKind } from "./mail-capture";

export type VerificationMailer = (message: { to: string; code: string }) => Promise<void>;

const resendEndpoint = "https://api.resend.com/emails";
type Mail = { to: string; kind: MailKind; subject: string; text: string; value: string };
type Mailer = (message: Mail) => Promise<void>;
const subject = "Verify your DevAxis email";

function messageText(code: string): string {
  return `Enter this code on the DevAxis Team invitations page. It expires in 15 minutes.\n\n${code}\n\nIf you did not request this code, ignore this email.`;
}

function transportUnavailable(): ApiError {
  return new ApiError("SERVICE_UNAVAILABLE", {
    details: [{ path: [], code: "email_verification_transport_unavailable" }],
  });
}

async function sendMail(
  endpoint: string | URL,
  payload: object,
  headers?: Record<string, string>,
): Promise<void> {
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(payload),
      cache: "no-store",
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    await response.body?.cancel();
    if (response.ok) return;
  } catch {
    // The response and exception can contain message data. Return only the fixed API error.
  }
  throw new ApiError("SERVICE_UNAVAILABLE");
}

function getResendMailer(): Mailer {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_VERIFICATION_FROM;
  return ({ to, subject, text }) =>
    sendMail(
      resendEndpoint,
      { from, to: [to], subject, text },
      { authorization: "Bearer " + apiKey, "user-agent": "Developer-Workspace" },
    );
}

function getMailer(): Mailer {
  try {
    validateMailEnv(process.env);
  } catch {
    throw transportUnavailable();
  }
  if (process.env.MAIL_TRANSPORT === "capture") {
    return async ({ to, kind, value }) => {
      try {
        await captureMail(captureDirectory(process.env.BETTER_AUTH_URL!), kind, to, value);
      } catch {
        throw transportUnavailable();
      }
    };
  }
  return getResendMailer();
}

export function getVerificationMailer(): VerificationMailer {
  const send = getMailer();
  return ({ to, code }) =>
    send({ to, kind: "invitation", subject, text: messageText(code), value: code });
}

export function sendAuthLink(to: string, kind: "verify" | "reset", link: string): Promise<void> {
  const reset = kind === "reset";
  const instruction = reset
    ? "Use this link to reset your DevAxis password. It expires in 30 minutes."
    : "Use this link to verify your DevAxis email and set your password. It expires in 24 hours.";
  return getMailer()({
    to,
    kind,
    subject: reset ? "Reset your DevAxis password" : subject,
    text: `${instruction}\n\n${link}\n\nIf you did not request this link, ignore this email.`,
    value: link,
  });
}
