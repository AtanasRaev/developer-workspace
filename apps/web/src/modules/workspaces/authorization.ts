import "server-only";
import type { PrismaClient } from "@/generated/prisma/client";
import type { Auth } from "@/lib/auth";

/** The authenticated caller. It never holds the session token. */
export interface Principal {
  readonly userId: string;
  /** v0.2 adds "token" for API tokens. */
  readonly authMethod: "session";
  readonly sessionId: string;
}

export interface RequireAuthOptions {
  /** Receives the `set-cookie` values of a session refresh or a cleared session cookie. */
  responseHeaders?: Headers;
  auth?: Auth;
  db?: PrismaClient;
}

/**
 * Returns the principal of the request or throws ApiError UNAUTHENTICATED.
 * Phase 3 of v0.0.4 implements the session check and the personal workspace repair.
 */
export async function requireAuth(
  headers: Headers,
  options: RequireAuthOptions = {},
): Promise<Principal> {
  void headers;
  void options;
  throw new Error("requireAuth is not implemented yet.");
}
