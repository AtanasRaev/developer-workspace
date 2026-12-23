import "server-only";
import { createHash } from "node:crypto";
import {
  type CreateGitHubAttachmentInput,
  type GitHubAttachmentTarget,
  GITHUB_ATTACHMENT_LIMIT,
  githubIssueUrl,
  githubCommitUrl,
  githubRepositoryUrl,
  GitHubCommitSha,
  GitHubRepositoryName,
} from "@devws/contracts";
import { z } from "zod";
import type { GitHubAttachment, Prisma } from "@/generated/prisma/client";
import { ApiError, validationError } from "@/lib/api/errors";
import { limitRequestsPerMinute } from "@/lib/api/rate-limit";
import { getDb } from "@/lib/db";
import { requirePersonalWorkspaceOwner, type Principal } from "@/modules/workspaces/authorization";
import { requireGitHubListingConnection } from ".";
import { isAttachmentBranchName } from "./attachment-branch";
import { requireWritableRepositoryOwner, resolveGitHubConnection } from "./connection";
import { savedSelect } from "./read-context";
import type { SavedOperation } from "./app-provider";
import { canOpenSaved, createSavedItem, openSavedItem, savedCandidate } from "./items";
import { verifyGitHubAttachment } from "./provider";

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

function withLockedParent<T>(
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

type Creation = { creationKey: string; connectionRevision: number; target: GitHubAttachmentTarget };
type Verification = Awaited<ReturnType<typeof verifyGitHubAttachment>>;

function confirmed(result: Verification) {
  if (result.status === "temporary_failure") throw new ApiError("SERVICE_UNAVAILABLE");
  if (result.status !== "verified") throw conflict("github_attachment_unavailable");
  return result;
}

function readSlot(db: Db, { workspaceId, projectId }: Parent) {
  return db.projectGitHubRepository.findUnique({
    where: { workspaceId_projectId: { workspaceId, projectId } },
    select: savedSelect,
  });
}

async function localCreation(
  db: Db,
  scope: Parent,
  { creationKey, connectionRevision, target }: Creation,
) {
  const { kind } = target;
  const value =
    kind === "ISSUE" ? String(target.number) : kind === "BRANCH" ? target.name : target.sha;
  const creationFingerprint = digest(JSON.stringify([kind, value, connectionRevision]));
  const original = await db.gitHubAttachment.findFirst({
    where: { ...scope, creationKey },
    select: { ...receipt, creationFingerprint: true, removedAt: true },
  });
  if (original) {
    if (original.creationFingerprint !== creationFingerprint)
      throw conflict("attachment_creation_key_reused");
    if (original.removedAt) throw conflict("attachment_create_removed");
    return {
      replay: { id: original.id, connectionRevision: original.connectionRevision },
    } as const;
  }

  return { value, kind, creationFingerprint } as const;
}

async function capacity(
  db: Db,
  scope: Parent,
  repositoryId: string,
  kind: GitHubAttachmentTarget["kind"],
  value: string,
) {
  const identity = {
    repositoryId,
    kind,
    targetKey: digest(value),
  };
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
  if (count >= GITHUB_ATTACHMENT_LIMIT) throw conflict("attachment_limit");
  return identity;
}

async function checkCreation(
  db: Db,
  scope: Parent,
  project: { archivedAt: Date | null },
  request: Creation,
) {
  const local = await localCreation(db, scope, request);
  if (local.replay) return { replay: local.replay } as const;
  const { kind, value, creationFingerprint } = local;
  const { connectionRevision } = request;
  const slot = await readSlot(db, scope);
  if (slot?.binding === "app") {
    const identity = await capacity(db, scope, slot.repositoryId!, kind, value);
    return {
      saved: savedCandidate(slot, project, connectionRevision),
      identity,
      creationFingerprint,
    } as const;
  }
  const pilot = requireGitHubListingConnection(
    scope.workspaceId,
    project,
    slot,
    connectionRevision,
    accessLost[kind],
  );
  if (!slot || !githubRepositoryUrl(slot.name, slot.url))
    throw conflict("github_binding_unavailable");
  const identity = await capacity(db, scope, String(pilot.binding.repositoryId), kind, value);
  return { pilot, identity, creationFingerprint } as const;
}

function insertAttachment(
  db: Db,
  principal: Principal,
  scope: Parent,
  request: Creation,
  {
    identity,
    creationFingerprint,
  }: { identity: Awaited<ReturnType<typeof capacity>>; creationFingerprint: string },
  accountId: string,
  { target, repositoryName }: Pick<VerifiedAttachment, "target" | "repositoryName">,
) {
  requireWritableRepositoryOwner(repositoryName);
  const fields =
    target.kind === "ISSUE"
      ? { issueNumber: BigInt(target.number), issueNodeId: target.nodeId }
      : target.kind === "BRANCH"
        ? { branchName: target.name, initialTipSha: target.initialTipSha }
        : { commitSha: target.sha };
  return db.gitHubAttachment.create({
    data: {
      ...scope,
      ...identity,
      ...fields,
      repositoryName,
      accountId,
      connectionRevision: request.connectionRevision,
      creationKey: request.creationKey,
      creationFingerprint,
      createdBy: principal.userId,
    },
    select: receipt,
  });
}

function saveAttachment(
  principal: Principal,
  parent: Parent,
  request: Creation,
  verified: () => VerifiedAttachment,
) {
  return withLockedParent(principal, parent, async (db, scope, project) => {
    const current = await checkCreation(db, scope, project, request);
    if (current.replay) return current.replay;
    const { pilot } = current;
    if (!pilot) throw conflict("github_binding_unavailable");
    const { binding, accountId, repositoryId, target, repositoryName } = verified();
    if (
      binding !== pilot.fingerprint ||
      accountId !== pilot.binding.accountId ||
      repositoryId !== pilot.binding.repositoryId
    )
      throw conflict("github_binding_unavailable");
    return insertAttachment(db, principal, scope, request, current, String(accountId), {
      target,
      repositoryName,
    });
  });
}

/** Accept only facts from server verification. */
export async function createGitHubAttachment(
  principal: Principal,
  parent: Parent,
  facts: VerifiedAttachment,
) {
  const parsed = verifiedAttachment.safeParse(facts);
  if (!parsed.success) throw validationError(parsed.error.issues);
  return saveAttachment(principal, parent, parsed.data, () => parsed.data);
}

function charge(principal: Principal) {
  return limitRequestsPerMinute(`github-attachment|${principal.userId}`, 20);
}

export async function verifyAndCreateGitHubAttachment(
  principal: Principal,
  parent: Parent,
  input: CreateGitHubAttachmentInput,
) {
  const { creationKey, connectionRevision, ...target } = input;
  const request = { creationKey, connectionRevision, target };
  const before = await withLockedParent(principal, parent, (db, scope, project) =>
    checkCreation(db, scope, project, request),
  );
  if (before.replay) return before.replay;

  await charge(principal);
  if (before.saved) {
    const { repositoryId, accountId } = before.saved;
    return createSavedItem(
      principal,
      before.saved,
      target,
      async (db, scope, verified) => {
        const current = await requireParent(db, scope.workspaceId, parent);
        const local = await localCreation(db, current, request);
        if (local.replay) return local.replay;
        if (verified) await capacity(db, current, repositoryId!, local.kind, local.value);
      },
      (db, scope, verified) => {
        if (verified.status !== "verified") throw new ApiError("INTERNAL_ERROR");
        return insertAttachment(
          db,
          principal,
          { ...parent, ...scope },
          request,
          before,
          accountId!,
          verified,
        );
      },
    );
  }
  const { pilot } = before;
  const result = await verifyGitHubAttachment(pilot, target);
  // Recheck access and concurrent receipts even if the provider failed.
  return saveAttachment(principal, parent, request, () => {
    const verified = confirmed(result);
    return {
      creationKey,
      connectionRevision,
      binding: pilot.fingerprint,
      repositoryId: pilot.binding.repositoryId,
      accountId: pilot.binding.accountId,
      repositoryName: verified.repositoryName,
      target: verified.target,
    };
  });
}

async function connection(db: Db, scope: Parent) {
  const slot = await readSlot(db, scope);
  if (slot?.binding === "app") return { saved: slot };
  const pilot = resolveGitHubConnection(scope.workspaceId, slot).connection;
  if (!slot || !pilot || !githubRepositoryUrl(slot.name, slot.url)) return null;
  return { pilot, revision: slot.revision };
}

function canOpen(
  principal: Principal,
  current: Awaited<ReturnType<typeof connection>>,
  row: {
    repositoryId: string | null;
    accountId: string | null;
    kind: GitHubAttachmentTarget["kind"];
  },
  purpose: "list" | "open",
) {
  if (current?.saved) return canOpenSaved(current.saved, principal, row.kind, row, purpose);
  return (
    !!current &&
    row.repositoryId === String(current.pilot.binding.repositoryId) &&
    row.accountId === String(current.pilot.binding.accountId)
  );
}

function savedTarget(
  row: Pick<GitHubAttachment, "kind" | "issueNumber" | "branchName" | "commitSha">,
): GitHubAttachmentTarget {
  switch (row.kind) {
    case "ISSUE":
      return { kind: row.kind, number: Number(row.issueNumber) };
    case "BRANCH":
      return { kind: row.kind, name: row.branchName! };
    case "COMMIT":
      return { kind: row.kind, sha: row.commitSha! };
  }
}

export function listGitHubAttachments(principal: Principal, parent: Parent) {
  return getDb().$transaction(
    async (db) => {
      const access = await authorize(db, principal, parent);
      const scope = await requireParent(db, access.workspaceId, parent);
      const current = await connection(db, scope);
      const rows = await db.gitHubAttachment.findMany({
        where: { ...scope, removedAt: null },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: GITHUB_ATTACHMENT_LIMIT,
        select: {
          id: true,
          kind: true,
          repositoryName: true,
          repositoryId: true,
          accountId: true,
          issueNumber: true,
          branchName: true,
          initialTipSha: true,
          commitSha: true,
          createdAt: true,
        },
      });
      return rows.map((row) => {
        const target = savedTarget(row);
        return {
          id: row.id,
          repositoryName: row.repositoryName!,
          createdAt: row.createdAt.toISOString(),
          canOpen: canOpen(principal, current, row, "list"),
          ...(target.kind === "BRANCH" ? { ...target, initialTipSha: row.initialTipSha! } : target),
        };
      });
    },
    { isolationLevel: "RepeatableRead" },
  );
}

export async function openGitHubAttachment(principal: Principal, parent: Parent, id: string) {
  const read = () =>
    withLockedParent(principal, parent, async (db, scope) => {
      if (!idSchema.safeParse(id).success) throw new ApiError("NOT_FOUND");
      const row = await db.gitHubAttachment.findUnique({
        where: { ...scope, id, removedAt: null },
        select: {
          repositoryId: true,
          accountId: true,
          kind: true,
          issueNumber: true,
          issueNodeId: true,
          branchName: true,
          commitSha: true,
        },
      });
      if (!row) throw new ApiError("NOT_FOUND");
      const current = await connection(db, scope);
      if (!current || !canOpen(principal, current, row, "open"))
        throw conflict("github_connection_changed");
      return { ...current, target: savedTarget(row), nodeId: row.issueNodeId };
    });

  const before = await read();
  await charge(principal);
  if (before.saved) {
    return openSavedItem(
      principal,
      before.saved,
      { ...parent, id },
      before.target,
      (verified, operation) => {
        if (verified.status !== "verified") throw new ApiError("INTERNAL_ERROR");
        return destination(verified, before.nodeId, operation);
      },
    );
  }
  const result = await verifyGitHubAttachment(before.pilot, before.target);
  const after = await read();
  if (before.pilot.fingerprint !== after.pilot?.fingerprint || before.revision !== after.revision)
    throw conflict("github_revision");
  return destination(confirmed(result), after.nodeId);
}

function destination(
  { target, repositoryName }: ReturnType<typeof confirmed>,
  nodeId: string | null,
  operation?: SavedOperation,
) {
  if (target.kind === "ISSUE" && target.nodeId !== nodeId) {
    operation?.failure("unavailable");
    throw conflict("github_attachment_unavailable");
  }
  const url =
    target.kind === "ISSUE"
      ? githubIssueUrl(repositoryName, target.number)
      : githubCommitUrl(
          repositoryName,
          target.kind === "BRANCH" ? target.initialTipSha : target.sha,
        );
  if (!url) throw new ApiError("SERVICE_UNAVAILABLE");
  return url;
}

export function removeGitHubAttachment(principal: Principal, parent: Parent, id: string) {
  return withLockedParent(principal, parent, async (db, scope, project) => {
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
