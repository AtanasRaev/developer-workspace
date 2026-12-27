import "server-only";
import { writableRepositoryOwner } from "@devws/contracts/github-repository-values";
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
import { type Principal } from "@/modules/workspaces/authorization";
import { requireGitHubListingConnection } from ".";
import { isAttachmentBranchName } from "./attachment-branch";
import { requireWritableRepositoryOwner, resolveGitHubConnection } from "./connection";
import { readContext, type Context, type ItemParent } from "./read-context";
import type { SavedOperation } from "./app-provider";
import {
  withItemLock,
  itemRights,
  requirePersonalPilot,
  canOpenSaved,
  createSavedItem,
  openSavedItem,
  savedCandidate,
} from "./items";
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

type Parent = { workspaceId: string; projectId: string } & ItemParent;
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

function withLockedParent<T>(
  principal: Principal,
  parent: Parent,
  action: (db: Db, scope: Parent, context: Context) => Promise<T>,
  change = true,
) {
  return withItemLock(principal, parent.workspaceId, parent.projectId, parent, action, change);
}

type Creation = { creationKey: string; connectionRevision: number; target: GitHubAttachmentTarget };
type Verification = Awaited<ReturnType<typeof verifyGitHubAttachment>>;

function confirmed(result: Verification) {
  if (result.status === "temporary_failure") throw new ApiError("SERVICE_UNAVAILABLE");
  if (result.status !== "verified") throw conflict("github_attachment_unavailable");
  return result;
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

async function checkCreation(db: Db, scope: Parent, context: Context, request: Creation) {
  const local = await localCreation(db, scope, request);
  if (local.replay) return { replay: local.replay } as const;
  const { kind, value, creationFingerprint } = local;
  const { connectionRevision } = request;
  const { slot, project } = context;
  if (slot?.binding === "app") {
    const identity = await capacity(db, scope, slot.repositoryId!, kind, value);
    return {
      context,
      saved: savedCandidate(slot, project, connectionRevision),
      identity,
      creationFingerprint,
    } as const;
  }
  requirePersonalPilot(context);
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
  return withLockedParent(principal, parent, async (db, scope, context) => {
    const current = await checkCreation(db, scope, context, request);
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
  const before = await withLockedParent(principal, parent, (db, scope, context) =>
    checkCreation(db, scope, context, request),
  );
  if (before.replay) return before.replay;

  await charge(principal);
  if (before.saved) {
    const { repositoryId, accountId } = before.saved;
    return createSavedItem(
      principal,
      before.saved,
      before.context,
      target,
      async (db, scope, verified) => {
        const current = { ...parent, ...scope };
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

function connection(context: Context) {
  const { slot, workspaceId, connectorOwner } = context;
  if (slot?.binding === "app") return { saved: slot, context, connectorOwner };
  if (context.team) return null;
  const pilot = resolveGitHubConnection(workspaceId, slot).connection;
  if (!slot || !pilot || !githubRepositoryUrl(slot.name, slot.url)) return null;
  return { pilot, revision: slot.revision };
}

function canOpen(
  current: Awaited<ReturnType<typeof connection>>,
  row: {
    repositoryId: string | null;
    accountId: string | null;
    kind: GitHubAttachmentTarget["kind"];
  },
  purpose: "list" | "open",
) {
  if (current?.saved)
    return canOpenSaved(current.saved, current.connectorOwner, row.kind, row, purpose);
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

export async function listGitHubAttachments(principal: Principal, parent: Parent) {
  return (await attachmentList(principal, parent)).data;
}

type AttachmentRow = Pick<
  GitHubAttachment,
  | "id"
  | "kind"
  | "repositoryName"
  | "repositoryId"
  | "accountId"
  | "issueNumber"
  | "branchName"
  | "initialTipSha"
  | "commitSha"
  | "createdAt"
>;

function projectAttachments(
  context: Context,
  current: ReturnType<typeof connection>,
  rows: AttachmentRow[],
) {
  const data = rows.map((row) => {
    const target = savedTarget(row);
    return {
      id: row.id,
      repositoryName: row.repositoryName!,
      createdAt: row.createdAt.toISOString(),
      canOpen: canOpen(current, row, "list"),
      ...(target.kind === "BRANCH" ? { ...target, initialTipSha: row.initialTipSha! } : target),
    };
  });
  return {
    data,
    rights: itemRights(context),
    writableOwner: !!context.slot?.name && writableRepositoryOwner(context.slot.name),
  };
}

// Only the Time page needs the attachments. Its session IDs come from the
// authorized page in this transaction. Apply the limit to each session.
export async function sessionAttachments(
  db: Db,
  context: Context,
  projectId: string,
  ids: string[],
) {
  const rows = ids.length
    ? await db.$queryRaw<(AttachmentRow & { sessionId: string })[]>`
    SELECT s.id AS "sessionId", a.*
    FROM unnest(${ids}::uuid[]) AS s(id)
    CROSS JOIN LATERAL (
      SELECT id, kind, "repositoryName", "repositoryId", "accountId", "issueNumber",
             "branchName", "initialTipSha", "commitSha", "createdAt"
      FROM "GitHubAttachment"
      WHERE "workspaceId" = ${context.workspaceId}::uuid AND "projectId" = ${projectId}::uuid
        AND "sessionId" = s.id AND "removedAt" IS NULL
      ORDER BY "createdAt" DESC, id DESC
      LIMIT ${GITHUB_ATTACHMENT_LIMIT}
    ) a
    ORDER BY s.id, a."createdAt" DESC, a.id DESC
  `
    : [];
  const groups = new Map(ids.map((id) => [id, [] as AttachmentRow[]]));
  for (const row of rows) groups.get(row.sessionId)!.push(row);
  const current = connection(context);
  return new Map(ids.map((id) => [id, projectAttachments(context, current, groups.get(id)!)]));
}

export async function attachmentList(principal: Principal, parent: Parent) {
  const { data, rights } = await attachmentPage(principal, parent);
  return { data, rights };
}

export function attachmentPage(principal: Principal, parent: Parent) {
  return getDb().$transaction(
    async (db) => {
      const context = await readContext(principal, parent.workspaceId, parent.projectId, {
        db,
        request: { parent, change: false },
      });
      const scope = { ...parent, workspaceId: context.workspaceId };
      const current = connection(context);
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
      return projectAttachments(context, current, rows);
    },
    { isolationLevel: "RepeatableRead" },
  );
}

export async function openGitHubAttachment(principal: Principal, parent: Parent, id: string) {
  const read = () =>
    withLockedParent(
      principal,
      parent,
      async (db, scope, context) => {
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
        const current = connection(context);
        if (!current || !canOpen(current, row, "open")) throw conflict("github_connection_changed");
        return { ...current, target: savedTarget(row), nodeId: row.issueNodeId };
      },
      false,
    );

  const before = await read();
  await charge(principal);
  if (before.saved) {
    return openSavedItem(
      principal,
      before.saved,
      before.context,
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
  return withLockedParent(principal, parent, async (db, scope, context) => {
    if (!idSchema.safeParse(id).success) throw new ApiError("NOT_FOUND");
    const row = await db.gitHubAttachment.findUnique({
      where: { ...scope, id },
      select: { id: true, removedAt: true },
    });
    if (!row) throw new ApiError("NOT_FOUND");
    if (row.removedAt) return { id: row.id };
    if (context.project.archivedAt) throw conflict("github_archived");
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
