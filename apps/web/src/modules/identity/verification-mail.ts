import "server-only";
import { validateMailEnv } from "@/lib/env/mail";
import { ApiError } from "@/lib/api/errors";
import { getAuthEnv, getDatabaseEnv } from "@/lib/env/server";
import { captureMail, type MailKind } from "./mail-capture";

export type VerificationMailer = (message: { to: string; code: string }) => Promise<void>;

const loopback = new Set(["127.0.0.1", "[::1]", "localhost"]);
const resendEndpoint = "https://api.resend.com/emails";
type Mail = { to: string; kind: MailKind; subject: string; text: string; value: string };
type Mailer = (message: Mail) => Promise<void>;
const subject = "Verify your Developer Workspace email";

function messageText(code: string): string {
  return "Enter this code on the Team invitations page. It expires in 15 minutes.\n\n" + code;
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

/** Mailpit stores the development message in its local inbox. The app does not log the code. */
function getMailpitMailer(): Mailer {
  let inbox: URL;
  try {
    inbox = new URL(process.env.EMAIL_VERIFICATION_MAILPIT_URL ?? "");
    if (
      process.env.VERCEL ||
      !loopback.has(new URL(getAuthEnv().BETTER_AUTH_URL).hostname) ||
      !loopback.has(new URL(getDatabaseEnv().DATABASE_URL).hostname) ||
      inbox.protocol !== "http:" ||
      inbox.hostname !== "127.0.0.1" ||
      !inbox.port ||
      inbox.href !== inbox.origin + "/"
    ) {
      throw new Error();
    }
  } catch {
    throw transportUnavailable();
  }

  return ({ to, subject, text }) =>
    sendMail(new URL("/api/v1/send", inbox), {
      From: { Email: "verification@example.invalid" },
      To: [{ Email: to }],
      Subject: subject,
      Text: text,
    });
}

function getMailer(): Mailer {
  try {
    validateMailEnv(process.env);
  } catch {
    throw transportUnavailable();
  }
  const capture = process.env.EMAIL_CAPTURE_DIR;
  if (capture) {
    return async ({ to, kind, value }) => {
      try {
        await captureMail(capture, kind, to, value);
      } catch {
        throw transportUnavailable();
      }
    };
  }
  const transport = process.env.EMAIL_VERIFICATION_TRANSPORT;
  if (transport === "resend") return getResendMailer();
  if (!transport) return getMailpitMailer();
  throw transportUnavailable();
}

export function getVerificationMailer(): VerificationMailer {
  const send = getMailer();
  return ({ to, code }) =>
    send({ to, kind: "invitation", subject, text: messageText(code), value: code });
}

export function sendAuthLink(to: string, kind: "verify" | "reset", link: string): Promise<void> {
  const reset = kind === "reset";
  const instruction = reset
    ? "Use this link to reset your Developer Workspace password. It expires in 30 minutes."
    : "Use this link to verify your Developer Workspace email. It expires in 24 hours.";
  return getMailer()({
    to,
    kind,
    subject: reset ? "Reset your Developer Workspace password" : subject,
    text: `${instruction}\n\n${link}`,
    value: link,
  });
}
