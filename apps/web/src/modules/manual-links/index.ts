import "server-only";
import { requireWritableRepositoryOwner } from "@/modules/github-repositories/connection";
import { readContext, type Context } from "@/modules/github-repositories/read-context";
import {
  withItemLock,
  itemRights,
  requirePersonalPilot,
  createSavedItem,
  savedCandidate,
} from "@/modules/github-repositories/items";
import { createHash } from "node:crypto";
import {
  ProjectIdParams,
  githubPullRequestUrl,
  TaskIdParams,
  type CreateConnectedPullRequestLinkInput,
  type CreateRepositoryLinkInput,
  type ManualLinkItem,
  type UpdateRepositoryLinkInput,
} from "@devws/contracts";
import {
  MANUAL_LINK_LIMIT,
  MAX_MANUAL_LINK_REVISION,
  ManualLinkId,
  PullRequestLinkUrl,
  RepositoryLinkUrl,
} from "@devws/contracts/manual-link-values";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { requireGitHubPullRequestConnection } from "@/modules/github-repositories";
import { verifyGitHubPullRequest } from "@/modules/github-repositories/provider";
import { type Principal, requirePersonalWorkspaceOwner } from "@/modules/workspaces/authorization";

type LinkTarget = { projectId: string; taskId?: string };
type LinkScope = LinkTarget & { workspaceId: string };
type LinkDb = Pick<Prisma.TransactionClient, "projectRepositoryLink" | "taskPullRequestLink">;
type FindLink = { id: string; removedAt: null } | { creationKey: string };

const linkFields = {
  id: true,
  url: true,
  label: true,
  revision: true,
  createdAt: true,
  updatedAt: true,
} as const;
const receiptFields = { ...linkFields, creationFingerprint: true, removedAt: true } as const;
type LinkRow = Prisma.ProjectRepositoryLinkGetPayload<{ select: typeof linkFields }>;

const conflict = (code: string) => new ApiError("CONFLICT", { details: [{ path: [], code }] });

async function authorize(
  principal: Principal,
  requestedWorkspaceId: string,
  target: LinkTarget,
  db: Pick<Prisma.TransactionClient, "workspaceMember" | "workspace">,
): Promise<LinkScope> {
  const { workspaceId } = await requirePersonalWorkspaceOwner(principal, requestedWorkspaceId, db);
  if (
    !ProjectIdParams.shape.projectId.safeParse(target.projectId).success ||
    (target.taskId !== undefined && !TaskIdParams.shape.taskId.safeParse(target.taskId).success)
  ) {
    throw new ApiError("NOT_FOUND");
  }
  return { workspaceId, projectId: target.projectId, taskId: target.taskId };
}

async function requireTask(
  db: Pick<Prisma.TransactionClient, "task">,
  { workspaceId, projectId, taskId }: LinkScope,
): Promise<void> {
  if (taskId === undefined) return;
  const task = await db.task.findUnique({
    where: { id: taskId, workspaceId, projectId },
    select: { id: true },
  });
  if (!task) throw new ApiError("NOT_FOUND");
}

function toLinkItem(scope: LinkScope, row: LinkRow): ManualLinkItem {
  const urlSchema = scope.taskId === undefined ? RepositoryLinkUrl : PullRequestLinkUrl;
  const url = urlSchema.safeParse(row.url);
  if (!url.success || url.data !== row.url) throw new ApiError("INTERNAL_ERROR");
  return {
    id: row.id,
    url: url.data,
    label: row.label,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const orderBy = [
  { createdAt: "desc" },
  { id: "desc" },
] satisfies Prisma.ProjectRepositoryLinkOrderByWithRelationInput[];

export async function listRepositoryLinks(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
) {
  const db = getDb();
  const scope = await authorize(principal, requestedWorkspaceId, { projectId }, db);
  const { workspaceId } = scope;
  const project = await db.project.findUnique({
    where: { workspaceId_id: { workspaceId, id: projectId } },
    select: { id: true },
  });
  if (!project) throw new ApiError("NOT_FOUND");
  const rows = await db.projectRepositoryLink.findMany({
    where: { workspaceId, projectId, removedAt: null },
    select: linkFields,
    orderBy,
    take: MANUAL_LINK_LIMIT,
  });
  return rows.map((row) => toLinkItem(scope, row));
}

export function pullRequestList(
  principal: Principal,
  workspace: string,
  projectId: string,
  taskId: string,
) {
  return getDb().$transaction(
    async (db) => {
      const context = await readContext(principal, workspace, projectId, {
        db,
        request: { parent: { taskId }, change: false },
      });
      const scope = { workspaceId: context.workspaceId, projectId, taskId };
      const rows = await db.taskPullRequestLink.findMany({
        where: { ...scope, removedAt: null },
        select: linkFields,
        orderBy,
        take: MANUAL_LINK_LIMIT,
      });
      return { data: rows.map((row) => toLinkItem(scope, row)), rights: itemRights(context) };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

export async function listPullRequestLinks(
  principal: Principal,
  workspace: string,
  projectId: string,
  taskId: string,
) {
  return (await pullRequestList(principal, workspace, projectId, taskId)).data;
}

async function writeLink<T>(
  principal: Principal,
  requestedWorkspaceId: string,
  target: LinkTarget,
  write: (
    transaction: Prisma.TransactionClient,
    scope: LinkScope,
    archivedAt: Date | null,
  ) => Promise<T>,
): Promise<T> {
  try {
    return await getDb().$transaction(
      async (transaction) => {
        const scope = await authorize(principal, requestedWorkspaceId, target, transaction);
        const { workspaceId, projectId } = scope;
        // Link writes serialize at the project. They never lock the workspace or a time row.
        const [project] = await transaction.$queryRaw<{ archivedAt: Date | null }[]>`
        SELECT "archivedAt"
        FROM "Project"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "id" = ${projectId}::uuid
        FOR NO KEY UPDATE
      `;
        if (!project) throw new ApiError("NOT_FOUND");
        await requireTask(transaction, scope);
        return write(transaction, scope, project.archivedAt);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
    );
  } catch (error) {
    if (
      isUniqueViolation(error, "ProjectRepositoryLink_scope_url_key") ||
      isUniqueViolation(error, "TaskPullRequestLink_scope_url_key")
    ) {
      throw conflict("link_duplicate");
    }
    throw error;
  }
}

function findLink(db: LinkDb, { workspaceId, projectId, taskId }: LinkScope, filter: FindLink) {
  return taskId === undefined
    ? db.projectRepositoryLink.findFirst({
        where: { workspaceId, projectId, ...filter },
        select: receiptFields,
      })
    : db.taskPullRequestLink.findFirst({
        where: { workspaceId, projectId, taskId, ...filter },
        select: receiptFields,
      });
}

export function createManualLink(
  principal: Principal,
  workspaceId: string,
  target: LinkTarget,
  { url, label = null, creationKey }: CreateRepositoryLinkInput,
): Promise<ManualLinkItem> {
  return writeLink(principal, workspaceId, target, async (db, scope, archivedAt) => {
    if (archivedAt !== null) throw conflict("link_archived");
    const creationFingerprint = createHash("sha256")
      .update(JSON.stringify([url, label]))
      .digest("hex");
    const replay = await readCreationReceipt(db, scope, creationKey, creationFingerprint);
    return replay ?? insertLink(db, scope, { url, label, creationKey, creationFingerprint });
  });
}

async function readCreationReceipt(
  db: LinkDb,
  scope: LinkScope,
  creationKey: string,
  fingerprint: string,
) {
  const original = await findLink(db, scope, { creationKey });
  if (!original) return null;
  if (original.creationFingerprint !== fingerprint) throw conflict("link_creation_key_reused");
  if (original.removedAt !== null) throw conflict("link_create_removed");
  return toLinkItem(scope, original);
}

async function insertLink(
  db: LinkDb,
  scope: LinkScope,
  fields: { url: string; label: string | null; creationKey: string; creationFingerprint: string },
) {
  await requireCapacity(db, scope);
  return saveLink(db, scope, fields);
}

async function requireCapacity(db: LinkDb, { workspaceId, projectId, taskId }: LinkScope) {
  const parent = { workspaceId, projectId };
  const count =
    taskId === undefined
      ? await db.projectRepositoryLink.count({ where: { ...parent, removedAt: null } })
      : await db.taskPullRequestLink.count({ where: { ...parent, taskId, removedAt: null } });
  if (count >= MANUAL_LINK_LIMIT) throw conflict("link_limit");
}

async function saveLink(db: LinkDb, scope: LinkScope, fields: Parameters<typeof insertLink>[2]) {
  const { workspaceId, projectId, taskId } = scope;
  const parent = { workspaceId, projectId };
  requireWritableRepositoryOwner(fields.url.slice("https://github.com/".length));
  const data = { ...parent, ...fields };
  const link =
    taskId === undefined
      ? await db.projectRepositoryLink.create({ data, select: linkFields })
      : await db.taskPullRequestLink.create({ data: { ...data, taskId }, select: linkFields });
  return toLinkItem(scope, link);
}

export async function createConnectedPullRequestLink(
  principal: Principal,
  workspaceId: string,
  target: { projectId: string; taskId: string },
  { number, connectionRevision, creationKey }: CreateConnectedPullRequestLinkInput,
): Promise<ManualLinkItem> {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  const creationFingerprint = createHash("sha256")
    .update(JSON.stringify(["github_pull_request", number, connectionRevision]))
    .digest("hex");

  async function checkTarget(db: LinkDb, scope: LinkScope, url: string) {
    const existing = await db.taskPullRequestLink.findFirst({
      where: { ...scope, url, removedAt: null },
      select: { id: true },
    });
    if (existing) throw conflict("link_duplicate");
  }

  // Both phases use the same project lock as link writes, archive, and connection changes.
  // Read an existing receipt before asking GitHub, including after disconnect or access loss.
  async function checkSelection(db: Prisma.TransactionClient, scope: LinkScope, context: Context) {
    const {
      slot,
      project: { archivedAt },
    } = context;
    const replay = await readCreationReceipt(db, scope, creationKey, creationFingerprint);
    if (replay) return { replay };
    if (slot?.binding === "app") {
      const url = githubPullRequestUrl(slot.name, number);
      if (url) await checkTarget(db, scope, url.toLowerCase());
      await requireCapacity(db, scope);
      return { context, saved: savedCandidate(slot, { archivedAt }, connectionRevision) };
    }
    requirePersonalPilot(context);
    return {
      pilot: requireGitHubPullRequestConnection(
        scope.workspaceId,
        { archivedAt },
        slot,
        connectionRevision,
      ),
    };
  }

  const original = await withItemLock(
    principal,
    workspaceId,
    target.projectId,
    { taskId: target.taskId },
    checkSelection,
  );
  if (original.replay) return original.replay;
  if (original.saved) {
    return createSavedItem(
      principal,
      original.saved,
      original.context,
      { kind: "PR", number },
      async (db, scope, verified) => {
        const parent = { ...scope, taskId: target.taskId };

        const replay = await readCreationReceipt(db, parent, creationKey, creationFingerprint);
        if (replay || !verified) return replay ?? undefined;
        if (verified.status !== "selected") throw new ApiError("INTERNAL_ERROR");
        await checkTarget(db, parent, verified.url);
        await requireCapacity(db, parent);
      },
      (db, scope, verified) => {
        if (verified.status !== "selected") throw new ApiError("INTERNAL_ERROR");
        return saveLink(
          db,
          { ...scope, taskId: target.taskId },
          { url: verified.url, label: null, creationKey, creationFingerprint },
        );
      },
    );
  }
  const result = await verifyGitHubPullRequest(original.pilot, number);
  return withItemLock(
    principal,
    workspaceId,
    target.projectId,
    { taskId: target.taskId },
    async (db, scope, context) => {
      const current = await checkSelection(db, scope, context);
      if (current.replay) return current.replay;
      if (current.pilot?.fingerprint !== original.pilot.fingerprint) {
        throw conflict("github_binding_unavailable");
      }
      if (result.status === "permission_missing") throw conflict("github_pr_permission");
      if (result.status === "access_lost") throw conflict("github_pr_access_lost");
      if (result.status === "unavailable") throw conflict("github_pr_unavailable");
      if (result.status !== "selected") throw new ApiError("SERVICE_UNAVAILABLE");
      const { url } = result;
      await checkTarget(db, scope, url);
      return insertLink(db, scope, { url, label: null, creationKey, creationFingerprint });
    },
  );
}

async function findEditableLink(
  db: LinkDb,
  scope: LinkScope,
  linkId: string,
  revision: number,
  archivedAt: Date | null,
): Promise<LinkRow> {
  if (!ManualLinkId.safeParse(linkId).success) throw new ApiError("NOT_FOUND");
  const link = await findLink(db, scope, { id: linkId, removedAt: null });
  if (!link) throw new ApiError("NOT_FOUND");
  if (archivedAt !== null) throw conflict("link_archived");
  if (link.revision !== revision) throw conflict("link_stale");
  return link;
}

async function advanceLink(
  db: LinkDb,
  { workspaceId, projectId, taskId }: LinkScope,
  { id, revision }: LinkRow,
  change: { url: string | null; label: string | null; removedAt?: Date },
): Promise<LinkRow> {
  if (revision === MAX_MANUAL_LINK_REVISION) throw conflict("link_stale");
  const where = { workspaceId, projectId, id, revision, removedAt: null };
  const data = { ...change, revision: { increment: 1 } };
  const [updated] =
    taskId === undefined
      ? await db.projectRepositoryLink.updateManyAndReturn({ where, data, select: linkFields })
      : await db.taskPullRequestLink.updateManyAndReturn({
          where: { ...where, taskId },
          data,
          select: linkFields,
        });
  if (!updated) throw conflict("link_stale");
  return updated;
}

export function updateManualLink(
  principal: Principal,
  workspaceId: string,
  target: LinkTarget,
  linkId: string,
  { url, label, revision }: UpdateRepositoryLinkInput,
): Promise<ManualLinkItem> {
  return writeLink(principal, workspaceId, target, async (db, scope, archivedAt) => {
    const link = await findEditableLink(db, scope, linkId, revision, archivedAt);
    const nextLabel = label === undefined ? link.label : label;
    if (link.url === url && link.label === nextLabel) return toLinkItem(scope, link);
    requireWritableRepositoryOwner(url.slice("https://github.com/".length));
    const updated = await advanceLink(db, scope, link, { url, label: nextLabel });
    return toLinkItem(scope, updated);
  });
}

export function removeManualLink(
  principal: Principal,
  workspaceId: string,
  target: LinkTarget,
  linkId: string,
  revision: number,
) {
  async function remove(db: Prisma.TransactionClient, scope: LinkScope, archivedAt: Date | null) {
    const link = await findEditableLink(db, scope, linkId, revision, archivedAt);
    const { id, revision: removedRevision } = await advanceLink(db, scope, link, {
      url: null,
      label: null,
      removedAt: new Date(),
    });
    return { id, revision: removedRevision };
  }
  if (target.taskId === undefined) return writeLink(principal, workspaceId, target, remove);
  return withItemLock(
    principal,
    workspaceId,
    target.projectId,
    { taskId: target.taskId },
    (db, scope, context) => remove(db, scope, context.project.archivedAt),
  );
}
