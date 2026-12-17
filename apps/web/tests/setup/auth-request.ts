import { randomBytes } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { expect } from "vitest";
import { captureFile, type MailKind } from "@/modules/identity/mail-capture";
import { type Auth, getAuth } from "@/lib/auth";

export const PASSWORD = randomBytes(24).toString("base64url");
export const BASE_URL = "http://localhost:3000";
export const SESSION_COOKIE = "better-auth.session_token";

export interface AuthRequestOptions {
  method?: "GET" | "POST";
  body?: unknown;
  cookie?: string;
  /** Sent as a single-value `x-forwarded-for` header. Use `null` to omit the header. */
  ip?: string | null;
  origin?: string;
  requestOrigin?: string;
  headers?: Record<string, string>;
  auth?: Auth;
  scheduleMail?: Parameters<Auth["handler"]>[2];
}

/** Sends a request to the Better Auth handler, as the route `/api/auth/[...all]` does. */
export function authRequest(path: string, options: AuthRequestOptions = {}): Promise<Response> {
  const {
    method = "POST",
    body,
    cookie,
    ip = "203.0.113.1",
    origin,
    requestOrigin = BASE_URL,
    auth = getAuth(),
    scheduleMail,
  } = options;
  const headers = new Headers(options.headers);
  headers.set("content-type", "application/json");
  if (ip !== null) headers.set("x-forwarded-for", ip);
  if (origin !== undefined) headers.set("origin", origin);
  if (cookie !== undefined) headers.set("cookie", cookie);
  return auth.handler(
    new Request(`${requestOrigin}/api/auth${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    false,
    scheduleMail,
  );
}

/** Returns `name=value` of the session cookie in the response, or undefined. */
export function sessionCookie(res: Response): string | undefined {
  for (const header of res.headers.getSetCookie()) {
    const pair = header.split(";", 1)[0]!;
    if (pair.startsWith(`${SESSION_COOKIE}=`) && pair.length > SESSION_COOKIE.length + 1) {
      return pair;
    }
  }
  return undefined;
}

export async function readCapturedMail(kind: MailKind, email: string): Promise<URL> {
  return new URL(
    await readFile(captureFile(process.env.DEVWS_TEST_MAIL_DIR!, kind, email), "utf8"),
  );
}

export async function verifyCapturedEmail(
  email: string,
  options: Pick<AuthRequestOptions, "auth" | "ip"> & { name?: string; password?: string } = {},
) {
  const link = await readCapturedMail("verify", email);
  const token = new URLSearchParams(link.hash.slice(1)).get("token");
  const res = await authRequest("/verify-email", {
    ...options,
    origin: BASE_URL,
    body: {
      token,
      name: options.name ?? "Owner",
      newPassword: options.password ?? PASSWORD,
    },
  });
  expect(res.status).toBe(200);
}

export function deleteCapturedMail(kind: MailKind, email: string) {
  return rm(captureFile(process.env.DEVWS_TEST_MAIL_DIR!, kind, email));
}
