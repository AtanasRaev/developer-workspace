function cookieName(origin: string) {
  return origin.startsWith("https://") ? "__Host-devws-appearance" : "devws-appearance";
}

export function appearanceCookie(origin: string, appearance: string): string {
  const value = appearance === "DARK" ? "dark" : appearance === "LIGHT" ? "light" : "";
  const secure = origin.startsWith("https://") ? "; Secure" : "";
  return `${cookieName(origin)}=${value}; Path=/; Max-Age=${value ? 31536000 : 0}; HttpOnly; SameSite=Lax${secure}`;
}

export function appendSignInAppearanceCookie(
  response: Response,
  origin: string,
  appearance: string | undefined,
) {
  if (response.ok && appearance !== undefined) {
    response.headers.append("set-cookie", appearanceCookie(origin, appearance));
  }
}

/** Read the literal cookie value. Do not decode a value such as %64ark. */
export function readAppearance(origin: string, header: string | null) {
  const prefix = cookieName(origin) + "=";
  const pair = header?.split(/;\s*/).find((part) => part.startsWith(prefix));
  const value = pair?.slice(prefix.length);
  return value === "dark" || value === "light" ? value : undefined;
}
