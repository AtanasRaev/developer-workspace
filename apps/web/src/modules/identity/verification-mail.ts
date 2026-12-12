import "server-only";
import { ApiError } from "@/lib/api/errors";
import { getAuthEnv, getDatabaseEnv } from "@/lib/env/server";

export type VerificationMailer = (message: { to: string; code: string }) => Promise<void>;

const loopback = new Set(["127.0.0.1", "[::1]", "localhost"]);

/** Mailpit stores the development message in its local inbox. The app does not log the code. */
export function getVerificationMailer(): VerificationMailer {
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
      inbox.href !== `${inbox.origin}/`
    ) {
      throw new Error();
    }
  } catch {
    throw new ApiError("SERVICE_UNAVAILABLE");
  }

  return async ({ to, code }) => {
    try {
      const response = await fetch(new URL("/api/v1/send", inbox), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          From: { Email: "verification@example.invalid" },
          To: [{ Email: to }],
          Subject: "Verify your Developer Workspace email",
          Text: `Enter this code on the Team invitations page. It expires in 15 minutes.\n\n${code}`,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(3000),
      });
      await response.body?.cancel();
      if (response.ok) return;
    } catch {
      // The response and exception can contain message data. Return only the fixed API error.
    }
    throw new ApiError("SERVICE_UNAVAILABLE");
  };
}
