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
  EMAIL_NOT_VERIFIED: "Verify your email before you sign in.",
  TOKEN_EXPIRED: "This link has expired. Request a new link.",
  INVALID_TOKEN: "This link is invalid, expired or already used. Request a new link.",
  PASSWORD_TOO_SHORT: "Use a password with 15 to 128 characters.",
  PASSWORD_TOO_LONG: "Use a password with 15 to 128 characters.",
  INVALID_EMAIL: "Enter a valid email address.",
  // The API gives the same response for an unknown email and a wrong password.
  INVALID_EMAIL_OR_PASSWORD: "The email or password is not correct.",
  INVALID_ORIGIN: "Reload the page and try again.",
  MISSING_OR_NULL_ORIGIN: "Reload the page and try again.",
  CROSS_SITE_NAVIGATION_LOGIN_BLOCKED: "Reload the page and try again.",
};

/** Only the inputs named by a refusal get aria-invalid. */
export function authErrorFields({
  status,
  code,
}: Pick<AuthFailure, "status" | "code">): readonly string[] {
  if (status >= 500 || status === 429) return [];
  switch (code) {
    case "SIGNUP_NOT_ALLOWED":
    case "INVALID_EMAIL":
      return ["email"];
    case "PASSWORD_TOO_SHORT":
    case "PASSWORD_TOO_LONG":
      return ["password", "newPassword"];
    case "INVALID_EMAIL_OR_PASSWORD":
      return ["email", "password"];
    default:
      return [];
  }
}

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

export interface AuthErrorResult {
  /** The fixed user message. */
  message: string;
  /** Input names that can clear this error. An empty list means the whole form. */
  fields: readonly string[];
}

/** Reads a failed auth response and returns its fixed user message. */
export async function readAuthError(response: Response): Promise<AuthErrorResult> {
  let code: string | undefined;
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object" && "code" in body && typeof body.code === "string") {
      code = body.code;
    }
  } catch {
    // A body that is not JSON gets the generic message.
  }
  const failure: AuthFailure = {
    status: response.status,
    code,
    retryAfter: response.headers.get("x-retry-after"),
  };
  return { message: authErrorMessage(failure), fields: authErrorFields(failure) };
}
