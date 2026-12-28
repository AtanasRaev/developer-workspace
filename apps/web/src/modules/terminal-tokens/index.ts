import "server-only";
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  type IssuedTerminalToken,
  TaskReadTokenSecret,
  type TerminalTokenIssueInput,
  type TerminalTokenPurpose,
  TerminalTokenSecret,
  type TerminalTokenSummary,
} from "@devws/contracts";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { lockCredentialIssuer } from "@/modules/identity/account-lock";
import {
  lockTimeProject,
  lockWorkspaceForTimeWrite,
  timeWriteTransaction,
} from "@/modules/time-tracking/locks";
import {
  type Principal,
  type TerminalPrincipal,
  requirePersonalWorkspaceOwner,
} from "@/modules/workspaces/authorization";

const TOKEN_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ACTIVE_TOKENS = 20;
export const MAX_LISTED_TOKENS = 100;
const tokenFields = {
  id: true,
  createdAt: true,
  expiresAt: true,
  revokedAt: true,
  purpose: true,
  control: true,
} as const;
export type TokenSummary = Prisma.ProjectTerminalTokenGetPayload<{ select: typeof tokenFields }>;

export function summary(token: TokenSummary): TerminalTokenSummary {
  return {
    id: token.id,
    purpose: token.purpose,
    control: token.control,
    createdAt: token.createdAt.toISOString(),
    expiresAt: token.expiresAt.toISOString(),
    revokedAt: token.revokedAt?.toISOString() ?? null,
  };
}

function digest(secret: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(createHash("sha256").update(secret, "utf8").digest());
}

const credentialFormats = {
  TIMER: { prefix: "dwst_", schema: TerminalTokenSecret },
  TASK_READ: { prefix: "dwsq_", schema: TaskReadTokenSecret },
} as const;

async function authenticateProjectToken(
  authorization: string,
  purpose: TerminalTokenPurpose,
): Promise<TerminalPrincipal> {
  const credential = authorization.slice(7);
  const { prefix, schema } = credentialFormats[purpose];
  if (!/^Bearer /i.test(authorization) || !schema.safeParse(credential).success) {
    throw new ApiError("UNAUTHENTICATED");
  }

  const id = credential.slice(prefix.length, prefix.length + 36);
  const token = await getDb().projectTerminalToken.findUnique({
    where: { id, user: { emailVerified: true } },
    select: {
      digest: true,
      purpose: true,
      control: true,
      expiresAt: true,
      revokedAt: true,
      userId: true,
      workspaceId: true,
      projectId: true,
    },
  });
  const expected = digest(credential);
  if (
    !token ||
    token.purpose !== purpose ||
    token.digest.length !== expected.length ||
    !timingSafeEqual(token.digest, expected) ||
    token.revokedAt !== null ||
    token.expiresAt.getTime() <= Date.now()
  ) {
    throw new ApiError("UNAUTHENTICATED");
  }

  return {
    authMethod: "token",
    tokenId: id,
    userId: token.userId,
    workspaceId: token.workspaceId,
    projectId: token.projectId,
    purpose: token.purpose,
    control: token.control,
  };
}

/** Restore can revoke the token between request authentication and project access. */
export async function requireActiveTerminalToken(
  db: Pick<Prisma.TransactionClient, "projectTerminalToken">,
  { tokenId, workspaceId, projectId, userId }: TerminalPrincipal,
) {
  if (
    !tokenId ||
    !(await db.projectTerminalToken.findUnique({
      where: {
        id: tokenId,
        workspaceId,
        projectId,
        userId,
        revokedAt: null,
        expiresAt: { gt: new Date() },
      },
      select: { id: true },
    }))
  )
    throw new ApiError("UNAUTHENTICATED");
}

export function authenticateTerminalToken(authorization: string): Promise<TerminalPrincipal> {
  return authenticateProjectToken(authorization, "TIMER");
}

export function authenticateTaskReadToken(authorization: string): Promise<TerminalPrincipal> {
  return authenticateProjectToken(authorization, "TASK_READ");
}

async function tokenScope(principal: Principal, requestedWorkspaceId: string, projectId: string) {
  if (principal.authMethod !== "session") throw new ApiError("FORBIDDEN");
  const { workspaceId, userId } = await requirePersonalWorkspaceOwner(
    principal,
    requestedWorkspaceId,
  );
  return { workspaceId, projectId: projectId.toLowerCase(), userId };
}

export async function listProjectTerminalTokens(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
): Promise<TerminalTokenSummary[]> {
  const scope = await tokenScope(principal, requestedWorkspaceId, projectId);
  const db = getDb();
  const project = await db.project.findUnique({
    where: { workspaceId_id: { workspaceId: scope.workspaceId, id: scope.projectId } },
    select: { id: true },
  });
  if (!project) throw new ApiError("NOT_FOUND");

  // A bounded list must include every usable token, even with many revoked records.
  const now = new Date();
  const active = { revokedAt: null, expiresAt: { gt: now } };
  const orderBy = [{ createdAt: "desc" }, { id: "desc" }] as const;
  const tokens = await db.$transaction(
    async (transaction) => {
      const current = await transaction.projectTerminalToken.findMany({
        where: { ...scope, ...active },
        orderBy: [...orderBy],
        select: tokenFields,
        take: MAX_LISTED_TOKENS,
      });
      if (current.length === MAX_LISTED_TOKENS) return current;
      const history = await transaction.projectTerminalToken.findMany({
        where: { ...scope, NOT: active },
        orderBy: [...orderBy],
        select: tokenFields,
        take: MAX_LISTED_TOKENS - current.length,
      });
      return [...current, ...history];
    },
    { isolationLevel: "RepeatableRead" },
  );
  return tokens.map(summary);
}

export async function issueProjectTerminalToken(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  { purpose, control }: TerminalTokenIssueInput,
): Promise<IssuedTerminalToken> {
  const scope = await tokenScope(principal, requestedWorkspaceId, projectId);
  return getDb().$transaction(async (transaction) => {
    await lockCredentialIssuer(transaction, principal);
    await lockWorkspaceForTimeWrite(transaction, scope.workspaceId);
    const project = await lockTimeProject(transaction, scope.workspaceId, scope.projectId);
    if (project.archivedAt !== null) {
      throw new ApiError("CONFLICT", {
        details: [{ path: [], code: "timer_project_archived" }],
      });
    }

    const createdAt = new Date();
    const count = await transaction.projectTerminalToken.count({
      where: { ...scope, revokedAt: null, expiresAt: { gt: createdAt } },
    });
    if (count >= MAX_ACTIVE_TOKENS) {
      throw new ApiError("CONFLICT", {
        details: [{ path: [], code: "terminal_token_limit" }],
      });
    }

    const id = randomUUID();
    const token = `${credentialFormats[purpose].prefix}${id}_${randomBytes(32).toString("base64url")}`;
    const saved = await transaction.projectTerminalToken.create({
      data: {
        ...scope,
        id,
        digest: digest(token),
        purpose,
        control,
        createdAt,
        expiresAt: new Date(createdAt.getTime() + TOKEN_LIFETIME_MS),
      },
      select: tokenFields,
    });
    return { ...summary(saved), token };
  }, timeWriteTransaction);
}

/** Restore holds the workspace and project locks until the token update commits. */
export async function revokeActiveProjectTokens(
  db: Prisma.TransactionClient,
  workspaceId: string,
  projectId: string,
) {
  const now = new Date();
  await db.projectTerminalToken.updateMany({
    where: { workspaceId, projectId, revokedAt: null, expiresAt: { gt: now } },
    data: { revokedAt: now },
  });
}

export async function revokeProjectTerminalToken(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  tokenId: string,
): Promise<TerminalTokenSummary> {
  const scope = await tokenScope(principal, requestedWorkspaceId, projectId);
  return getDb().$transaction(async (transaction) => {
    await lockWorkspaceForTimeWrite(transaction, scope.workspaceId);
    const where = { ...scope, id: tokenId };
    const token = await transaction.projectTerminalToken.findUnique({ where, select: tokenFields });
    if (!token) throw new ApiError("NOT_FOUND");
    if (token.revokedAt !== null) return summary(token);

    return summary(
      await transaction.projectTerminalToken.update({
        where,
        data: { revokedAt: new Date() },
        select: tokenFields,
      }),
    );
  }, timeWriteTransaction);
}
