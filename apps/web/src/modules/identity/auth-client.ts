/**
 * Calls the enabled Better Auth endpoints from the browser with plain `fetch`. The browser sends
 * the `Origin` header on these same-origin requests, so the Origin and CSRF checks pass.
 * The forms never send `callbackURL` or `rememberMe`.
 *
 * This module is client-safe: it has no server-only imports.
 */
import { sessionChanged } from "@/lib/account-events";
import {
  type AuthErrorResult,
  NETWORK_AUTH_ERROR,
  readAuthError,
} from "@/modules/identity/auth-errors";

export type AuthPostPath =
  | "/api/auth/sign-up/email"
  | "/api/auth/sign-in/email"
  | "/api/auth/sign-out"
  | "/api/auth/send-verification-email"
  | "/api/auth/request-password-reset"
  | "/api/auth/reset-password"
  | "/api/auth/verify-email";

export type AuthResult = { ok: true } | ({ ok: false } & AuthErrorResult);

export async function postAuth(
  path: AuthPostPath,
  body: Record<string, string> = {},
  fetchImpl: typeof fetch = fetch,
): Promise<AuthResult> {
  let response: Response;
  try {
    response = await fetchImpl(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { ok: false, message: NETWORK_AUTH_ERROR, fields: [] };
  }
  if (response.ok) {
    if (
      path === "/api/auth/sign-in/email" ||
      path === "/api/auth/sign-out" ||
      path === "/api/auth/reset-password"
    )
      sessionChanged();
    return { ok: true };
  }
  return { ok: false, ...(await readAuthError(response)) };
}
