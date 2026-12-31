import "server-only";
import type { TerminalTokenPurpose, WorkspaceRole } from "@devws/contracts";
import { z } from "zod";
import { cache } from "react";
import type { PrismaClient } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { type Auth, getAuth, getReadOnlySessionAuth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { ensurePersonalWorkspace, hasCompletePersonalSetup } from "@/modules/identity/bootstrap";

/** The authenticated caller. It never holds the session token. */
export interface SessionPrincipal {
  readonly userId: string;
  readonly authMethod: "session";
  readonly sessionId: string;
  /** Better Auth supplies this flag on a deferred session read. */
  readonly needsRefresh?: boolean;
}

export interface TerminalPrincipal {
  readonly userId: string;
  readonly authMethod: "token";
  readonly tokenId?: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly purpose: TerminalTokenPurpose;
  readonly control: boolean;
}

export type Principal = SessionPrincipal | TerminalPrincipal;

export interface RequireAuthOptions {
  /** Receives the `set-cookie` values of a session refresh or a cleared session cookie. */
  responseHeaders?: Headers;
  auth?: Auth;
  db?: PrismaClient;
  /**
   * `false` disables session refresh. Server components use `false` because they cannot send
   * the new cookie. The default is `true`. Personal setup repair remains enabled.
   */
  refresh?: boolean;
  /** Skip Personal setup repair, session refresh and expired-session deletion. Ignores `auth`. */
  readOnly?: true;
  /** Ask the read-only instance to report when the session needs renewal. */
  deferRefresh?: true;
}

/** The checked access of a principal to one workspace. Use its `workspaceId` for queries. */
export interface WorkspaceAccess {
  readonly workspaceId: string;
  readonly userId: string;
  readonly role: WorkspaceRole;
}

const API_ERROR_HEADERS = Symbol.for("better-call:api-error-headers");

interface BetterCallError {
  name: string;
  statusCode?: number;
  /**
   * The response headers of the failed call. Better Auth's dispatcher sets this symbol to the
   * merge of the context headers (for example a cleared session cookie) and `error.headers`
   * (better-auth `api/dispatch.mjs`, `mergeAPIErrorHeaders`). Thus `error.headers` is not copied
   * separately: that would duplicate `set-cookie` values.
   */
  [API_ERROR_HEADERS]?: unknown;
}

function isBetterCallApiError(error: unknown): error is BetterCallError {
  return error instanceof Error && error.name === "APIError";
}

function copySetCookies(source: unknown, target: Headers | undefined): void {
  if (!target || !(source instanceof Headers)) return;
  for (const cookie of source.getSetCookie()) {
    target.append("set-cookie", cookie);
  }
}

/**
 * Returns the principal of the request or throws ApiError UNAUTHENTICATED.
 *
 * - The session is checked on the server by Better Auth (database read, no cookie cache).
 * - A refreshed or cleared session cookie is copied to `options.responseHeaders`.
 * - With `refresh: false` or `readOnly: true`, the session is not refreshed.
 * - With `readOnly: true`, leave the Personal setup and expired session records as they are.
 * - Otherwise, if the Personal setup is not complete, the idempotent bootstrap repairs it.
 *   If the repair fails, the error is thrown (fail closed, 500).
 * - Errors other than a 401 from Better Auth are thrown (500).
 */
export async function requireAuth(
  headers: Headers,
  options: RequireAuthOptions = {},
): Promise<SessionPrincipal> {
  const auth = options.readOnly ? getReadOnlySessionAuth() : (options.auth ?? getAuth());
  // The read-only instance defers all writes. Let Better Auth report when renewal is due.
  const deferred = options.readOnly && options.deferRefresh;
  const result = await auth.api
    .getSession({
      headers,
      returnHeaders: true,
      ...(!deferred && (options.readOnly || options.refresh === false)
        ? { query: { disableRefresh: true } }
        : {}),
    })
    .catch((error: unknown) => {
      if (isBetterCallApiError(error)) {
        copySetCookies(error[API_ERROR_HEADERS], options.responseHeaders);
        if (error.statusCode === 401) {
          throw new ApiError("UNAUTHENTICATED");
        }
      }
      throw error;
    });
  copySetCookies(result.headers, options.responseHeaders);
  const session = result.response;
  if (!session?.user.emailVerified) {
    throw new ApiError("UNAUTHENTICATED");
  }

  const userId = session.user.id;
  if (!options.readOnly) await repairPersonalSetup(userId, options.db);
  return {
    userId,
    authMethod: "session",
    sessionId: session.session.id,
    ...(deferred && "needsRefresh" in session && typeof session.needsRefresh === "boolean"
      ? { needsRefresh: session.needsRefresh }
      : {}),
  };
}

export async function repairPersonalSetup(userId: string, db = getDb()) {
  if (!(await hasCompletePersonalSetup(userId, db))) await ensurePersonalWorkspace(userId, db);
}

const workspaceIdSchema = z.uuid();

// React shares reads only within one server render. Keep transaction clients separate.
const readMembership = cache(
  async (db: Pick<PrismaClient, "workspaceMember">, userId: string, workspaceId: string) =>
    db.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: { workspaceId: true, userId: true, role: true },
    }),
);

/**
 * Returns the membership of the principal in the workspace. A workspace ID that is not a UUID,
 * a workspace that does not exist and a workspace without a membership of the principal all give
 * the same WORKSPACE_NOT_FOUND error. Thus a client cannot find out which workspaces exist.
 */
export async function requireWorkspaceMember(
  principal: Pick<Principal, "userId">,
  workspaceId: string,
  db: Pick<PrismaClient, "workspaceMember"> = getDb(),
): Promise<WorkspaceAccess> {
  if (!workspaceIdSchema.safeParse(workspaceId).success) {
    throw new ApiError("WORKSPACE_NOT_FOUND");
  }
  const membership = await readMembership(db, principal.userId, workspaceId);
  if (!membership) {
    throw new ApiError("WORKSPACE_NOT_FOUND");
  }
  return membership;
}

/**
 * Returns the membership if its role is in `allowedRoles`. A member with another role gets
 * FORBIDDEN. A non-member gets WORKSPACE_NOT_FOUND (see requireWorkspaceMember).
 */
export async function requireWorkspaceRole(
  principal: Pick<Principal, "userId">,
  workspaceId: string,
  allowedRoles: readonly WorkspaceRole[],
  db: Pick<PrismaClient, "workspaceMember"> = getDb(),
): Promise<WorkspaceAccess> {
  const access = await requireWorkspaceMember(principal, workspaceId, db);
  if (!allowedRoles.includes(access.role)) {
    throw new ApiError("FORBIDDEN");
  }
  return access;
}

export function personalOwnerFilter(userId: string) {
  return { role: "OWNER", workspace: { ownerId: userId, type: "PERSONAL" } } as const;
}

/** Allows only the actual owner of a Personal workspace with an OWNER membership. */
export async function requirePersonalWorkspaceOwner(
  principal: Principal,
  requestedWorkspaceId: string,
  db: Pick<PrismaClient, "workspaceMember" | "workspace"> = getDb(),
): Promise<WorkspaceAccess> {
  const owner = personalOwnerFilter(principal.userId);
  const access = await requireWorkspaceRole(principal, requestedWorkspaceId, [owner.role], db);
  const workspace = await db.workspace.findFirst({
    where: { id: access.workspaceId, ...owner.workspace },
    select: { id: true },
  });
  if (!workspace) throw new ApiError("WORKSPACE_NOT_FOUND");
  return access;
}
