/**
 * Maps failed Better Auth responses (`/api/auth/*`) to fixed messages for the sign-in and
 * sign-up forms. The forms show only these texts, never a message from the server.
 *
 * This module is client-safe: it has no server-only imports.
 */

export const GENERIC_AUTH_ERROR = "Something went wrong. Try again.";
export const NETWORK_AUTH_ERROR =
  "Cannot connect to the server. Check your connection and try again.";

const MESSAGES: Readonly<Record<string, string>> = {
  SIGNUP_NOT_ALLOWED: "Registration is not available for this email address.",
  // The API already tells an allowed email that an account exists. The text stays neutral.
  USER_ALREADY_EXISTS: "Could not create the account. If you have an account, sign in.",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL:
    "Could not create the account. If you have an account, sign in.",
  PASSWORD_TOO_SHORT: "Use a password with 15 to 128 characters.",
  PASSWORD_TOO_LONG: "Use a password with 15 to 128 characters.",
  INVALID_EMAIL: "Enter a valid email address.",
  VALIDATION_ERROR: "Enter a valid email address.",
  // The API gives the same response for an unknown email and a wrong password.
  INVALID_EMAIL_OR_PASSWORD: "The email or password is not correct.",
  INVALID_ORIGIN: "Reload the page and try again.",
  MISSING_OR_NULL_ORIGIN: "Reload the page and try again.",
  CROSS_SITE_NAVIGATION_LOGIN_BLOCKED: "Reload the page and try again.",
};

export interface AuthFailure {
  status: number;
  /** The `code` field of the response body, if any. */
  code?: string;
  /** The `X-Retry-After` header of a 429 response, in seconds. */
  retryAfter?: string | null;
}

/** Returns the fixed user message for a failed auth response. */
export function authErrorMessage({ status, code, retryAfter }: AuthFailure): string {
  if (status === 429) {
    const seconds = Number(retryAfter);
    if (Number.isInteger(seconds) && seconds > 0 && seconds <= 3600) {
      return `Too many attempts. Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`;
    }
    return "Too many attempts. Try again later.";
  }
  if (status >= 500) return GENERIC_AUTH_ERROR;
  if (code !== undefined && Object.hasOwn(MESSAGES, code)) return MESSAGES[code]!;
  return GENERIC_AUTH_ERROR;
}

/** Reads a failed auth response and returns its fixed user message. */
export async function readAuthError(response: Response): Promise<string> {
  let code: string | undefined;
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object" && "code" in body && typeof body.code === "string") {
      code = body.code;
    }
  } catch {
    // A body that is not JSON gets the generic message.
  }
  return authErrorMessage({
    status: response.status,
    code,
    retryAfter: response.headers.get("x-retry-after"),
  });
}
