import { APIError } from "better-auth/api";

/**
 * Parses the comma-separated signup allowlist. Entries are trimmed and changed to lowercase.
 * Empty entries are removed. An empty or missing value gives an empty set.
 */
export function parseSignupAllowlist(raw?: string): ReadonlySet<string> {
  const entries = (raw ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  return new Set(entries);
}

/** Returns true when the email is in the allowlist. An empty allowlist rejects all emails. */
export function isSignupAllowed(email: string, allowlist: ReadonlySet<string>): boolean {
  return allowlist.has(email.trim().toLowerCase());
}

/** The error for a rejected registration. The message does not contain the email. */
export function signupNotAllowedError(): APIError {
  return new APIError("FORBIDDEN", {
    code: "SIGNUP_NOT_ALLOWED",
    message: "Registration is not allowed for this email address.",
  });
}
