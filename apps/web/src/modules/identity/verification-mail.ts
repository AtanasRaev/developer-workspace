import "server-only";
import { z } from "zod";
import { ApiError } from "@/lib/api/errors";
import { getAuthEnv, getDatabaseEnv } from "@/lib/env/server";

export type VerificationMailer = (message: { to: string; code: string }) => Promise<void>;

const loopback = new Set(["127.0.0.1", "[::1]", "localhost"]);
const resendEndpoint = "https://api.resend.com/emails";
const senderAddress = z.email();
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

function getResendMailer(): VerificationMailer {
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_VERIFICATION_FROM;
  if (
    !apiKey?.startsWith("re_") ||
    apiKey.length <= 3 ||
    /[^A-Za-z0-9_-]/.test(apiKey) ||
    !from ||
    from.trim() !== from ||
    !senderAddress.safeParse(from).success
  ) {
    throw transportUnavailable();
  }
  return ({ to, code }) =>
    sendMail(
      resendEndpoint,
      { from, to: [to], subject, text: messageText(code) },
      { authorization: "Bearer " + apiKey, "user-agent": "Developer-Workspace" },
    );
}

/** Mailpit stores the development message in its local inbox. The app does not log the code. */
function getMailpitMailer(): VerificationMailer {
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

  return ({ to, code }) =>
    sendMail(new URL("/api/v1/send", inbox), {
      From: { Email: "verification@example.invalid" },
      To: [{ Email: to }],
      Subject: subject,
      Text: messageText(code),
    });
}

export function getVerificationMailer(): VerificationMailer {
  const transport = process.env.EMAIL_VERIFICATION_TRANSPORT;
  if (transport === "resend") return getResendMailer();
  if (transport === undefined) return getMailpitMailer();
  throw transportUnavailable();
}
