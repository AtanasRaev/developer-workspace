import "server-only";
import { createHash } from "node:crypto";
import { GitHubCommitSha, GitHubRepositoryName } from "@devws/contracts";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError, validationError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { requirePersonalWorkspaceOwner, type Principal } from "@/modules/workspaces/authorization";
import { requireGitHubListingConnection } from ".";
import { isAttachmentBranchName } from "./attachment-branch";

const limit = 20;
const accessLost = {
  ISSUE: "github_issue_access_lost",
  BRANCH: "github_branch_access_lost",
  COMMIT: "github_commit_access_lost",
} as const;
const idSchema = z.uuid();
const conflict = (code: string) => new ApiError("CONFLICT", { details: [{ path: [], code }] });
const digest = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");
const receipt = { id: true, connectionRevision: true } as const;

type Parent = { workspaceId: string; projectId: string } & (
  { taskId: string; sessionId?: never } | { sessionId: string; taskId?: never }
);
type Db = Prisma.TransactionClient;

const verifiedAttachment = z.strictObject({
  creationKey: z.uuid(),
  connectionRevision: z.int().nonnegative().max(2147483647),
  binding: z.string().regex(/^[a-f0-9]{64}$/),
  repositoryId: z.int().positive(),
  accountId: z.int().positive(),
  repositoryName: GitHubRepositoryName,
  target: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("ISSUE"),
      number: z.int().positive(),
      nodeId: z.string().min(1),
    }),
    z.strictObject({
      kind: z.literal("BRANCH"),
      name: z.string().refine(isAttachmentBranchName),
      initialTipSha: GitHubCommitSha,
    }),
    z.strictObject({ kind: z.literal("COMMIT"), sha: GitHubCommitSha }),
  ]),
});
type VerifiedAttachment = z.infer<typeof verifiedAttachment>;

async function authorize(db: Db, principal: Principal, parent: Parent) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  const access = await requirePersonalWorkspaceOwner(principal, parent.workspaceId, db);
  if (
    !idSchema.safeParse(parent.projectId).success ||
    (parent.taskId === undefined) === (parent.sessionId === undefined) ||
    !idSchema.safeParse(parent.taskId ?? parent.sessionId).success
  )
    throw new ApiError("NOT_FOUND");
  return access;
}

async function requireParent(db: Db, workspaceId: string, parent: Parent): Promise<Parent> {
  const scope = { workspaceId, projectId: parent.projectId };
  const select = { id: true };
  if (parent.taskId !== undefined) {
    const task = await db.task.findUnique({ where: { ...scope, id: parent.taskId }, select });
    if (task) return { ...scope, taskId: task.id };
  } else {
    const session = await db.completedTimerSession.findUnique({
      where: { ...scope, id: parent.sessionId },
      select,
    });
    if (session) return { ...scope, sessionId: session.id };
  }
  throw new ApiError("NOT_FOUND");
}

function write<T>(
  principal: Principal,
  parent: Parent,
  action: (db: Db, scope: Parent, project: { archivedAt: Date | null }) => Promise<T>,
) {
  return getDb().$transaction(async (db) => {
    const access = await authorize(db, principal, parent);
    // Archive and connection changes take the same lock. Recheck access after the wait.
    const [project] = await db.$queryRaw<{ archivedAt: Date | null }[]>`
      SELECT "archivedAt" FROM "Project"
      WHERE "workspaceId" = ${access.workspaceId}::uuid AND id = ${parent.projectId}::uuid
      FOR NO KEY UPDATE
    `;
    if (!project) throw new ApiError("NOT_FOUND");
    const owner = await requirePersonalWorkspaceOwner(principal, access.workspaceId, db);
    return action(db, await requireParent(db, owner.workspaceId, parent), project);
  });
}

// Only the requested target and revision identify a retry. The verified name or tip can change.
function targetFields(target: VerifiedAttachment["target"]) {
  switch (target.kind) {
    case "ISSUE":
      return {
        value: String(target.number),
        fields: { issueNumber: BigInt(target.number), issueNodeId: target.nodeId },
      };
    case "BRANCH":
      return {
        value: target.name,
        fields: { branchName: target.name, initialTipSha: target.initialTipSha },
      };
    case "COMMIT":
      return { value: target.sha, fields: { commitSha: target.sha } };
  }
}

/** Accept only facts from server verification. No GitHub request runs under the lock. */
export function createGitHubAttachment(
  principal: Principal,
  parent: Parent,
  facts: VerifiedAttachment,
) {
  return write(principal, parent, async (db, scope, project) => {
    const parsed = verifiedAttachment.safeParse(facts);
    if (!parsed.success) throw validationError(parsed.error.issues);
    const {
      creationKey,
      connectionRevision,
      repositoryName,
      target,
      binding,
      accountId,
      repositoryId,
    } = parsed.data;
    const { kind } = target;
    const { value, fields } = targetFields(target);
    const creationFingerprint = digest(JSON.stringify([kind, value, connectionRevision]));
    const original = await db.gitHubAttachment.findFirst({
      where: { ...scope, creationKey },
      select: { ...receipt, creationFingerprint: true, removedAt: true },
    });
    if (original) {
      if (original.creationFingerprint !== creationFingerprint)
        throw conflict("attachment_creation_key_reused");
      if (original.removedAt) throw conflict("attachment_create_removed");
      return { id: original.id, connectionRevision: original.connectionRevision };
    }

    const { workspaceId, projectId } = scope;
    const slot = await db.projectGitHubRepository.findUnique({
      where: { workspaceId_projectId: { workspaceId, projectId } },
    });
    const pilot = requireGitHubListingConnection(
      workspaceId,
      project,
      slot,
      connectionRevision,
      accessLost[kind],
    );
    if (
      binding !== pilot.fingerprint ||
      accountId !== pilot.binding.accountId ||
      repositoryId !== pilot.binding.repositoryId
    )
      throw conflict("github_binding_unavailable");

    const identity = { repositoryId: String(repositoryId), kind, targetKey: digest(value) };
    const match = await db.gitHubAttachment.findFirst({
      where: { ...scope, ...identity, removedAt: null },
      select: { issueNumber: true, branchName: true, commitSha: true },
    });
    if (match) {
      if ((match.issueNumber?.toString() ?? match.branchName ?? match.commitSha) !== value)
        throw conflict("attachment_target_mismatch");
      throw conflict("attachment_exists");
    }
    const count = await db.gitHubAttachment.count({ where: { ...scope, removedAt: null } });
    if (count >= limit) throw conflict("attachment_limit");
    return db.gitHubAttachment.create({
      data: {
        ...scope,
        ...identity,
        ...fields,
        repositoryName,
        accountId: String(accountId),
        connectionRevision,
        creationKey,
        creationFingerprint,
        createdBy: principal.userId,
      },
      select: receipt,
    });
  });
}

export function listGitHubAttachments(principal: Principal, parent: Parent) {
  return getDb().$transaction(
    async (db) => {
      const access = await authorize(db, principal, parent);
      const scope = await requireParent(db, access.workspaceId, parent);
      return db.gitHubAttachment.findMany({
        where: { ...scope, removedAt: null },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: limit,
        select: {
          id: true,
          kind: true,
          repositoryName: true,
          issueNumber: true,
          branchName: true,
          initialTipSha: true,
          commitSha: true,
          createdAt: true,
        },
      });
    },
    { isolationLevel: "RepeatableRead" },
  );
}

export function removeGitHubAttachment(principal: Principal, parent: Parent, id: string) {
  return write(principal, parent, async (db, scope, project) => {
    if (!idSchema.safeParse(id).success) throw new ApiError("NOT_FOUND");
    const row = await db.gitHubAttachment.findUnique({
      where: { ...scope, id },
      select: { id: true, removedAt: true },
    });
    if (!row) throw new ApiError("NOT_FOUND");
    if (row.removedAt) return { id: row.id };
    if (project.archivedAt) throw conflict("github_archived");
    return db.gitHubAttachment.update({
      where: { ...scope, id: row.id },
      data: {
        removedAt: new Date(),
        removedBy: principal.userId,
        repositoryId: null,
        accountId: null,
        repositoryName: null,
        targetKey: null,
        issueNumber: null,
        issueNodeId: null,
        branchName: null,
        initialTipSha: null,
        commitSha: null,
      },
      select: { id: true },
    });
  });
}
