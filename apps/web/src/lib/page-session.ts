import "server-only";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { ApiError } from "@/lib/api/errors";
import { toPageFailure } from "@/lib/page-errors";
import {
  type SessionPrincipal,
  type RequireAuthOptions,
  requireAuth,
} from "@/modules/workspaces/authorization";

/**
 * Reads the session for a server component. Server components cannot set cookies, so the session
 * is read without a refresh (`refresh: false`): a refresh would extend the database session but
 * drop its cookie. The browser refreshes the session through `/api/v1/me` (SessionKeepAlive).
 * Use `readOnly: true` when the page must also skip Personal setup repair.
 *
 * Returns null when there is no valid session. Other errors are logged (class name and code only)
 * and thrown as a generic error (error boundary, 500). See `toPageFailure`.
 */
export async function readPageSession(
  requestHeaders: Headers,
  options: Pick<RequireAuthOptions, "auth" | "db" | "readOnly"> = {},
): Promise<SessionPrincipal | null> {
  try {
    return await requireAuth(requestHeaders, { ...options, refresh: false });
  } catch (error) {
    if (error instanceof ApiError && error.code === "UNAUTHENTICATED") {
      return null;
    }
    throw toPageFailure(error);
  }
}

/** The session of the current request, or null. One session read per mode per request (React cache). */
export const getPageSession = cache(async (readOnly?: true): Promise<SessionPrincipal | null> =>
  readPageSession(await headers(), { readOnly }),
);

/** The session of the current request. Without a valid session, redirects to `/sign-in`. */
export async function requirePageSession(
  options: Pick<RequireAuthOptions, "readOnly"> = {},
): Promise<SessionPrincipal> {
  const principal = await getPageSession(options.readOnly);
  if (!principal) {
    redirect("/sign-in");
  }
  return principal;
}
