const SESSION_COOKIE = "better-auth.session_token";

export function sessionCookieName(origin: string): string {
  return origin.startsWith("https://") ? `__Host-${SESSION_COOKIE}` : SESSION_COOKIE;
}
