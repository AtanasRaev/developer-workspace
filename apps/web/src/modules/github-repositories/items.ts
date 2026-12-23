import "server-only";
import { githubRepositoryUrl, type GitHubAttachmentTarget } from "@devws/contracts";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { limitRequestsPerMinute } from "@/lib/api/rate-limit";
import { getDb } from "@/lib/db";
import { getLogger, reduceLogArg } from "@/lib/logger";
import type { Principal } from "@/modules/workspaces/authorization";
import { configuredApp } from "./app";
import { Expired, hasPermission, SavedOperation, type Permission } from "./app-provider";
import { requireWritableRepositoryOwner } from "./connection";
import { fresh, hasSnapshot, lockConnectionProject, requireConnector, savedAccess } from "./flow";
import {
  verifyGitHubAttachment,
  verifyGitHubPullRequest,
  type VerifiedRepository,
} from "./provider";
import {
  readContext,
  type Context,
  type ItemParent,
  type OpenItem,
  type Saved,
} from "./read-context";
import { readSaved } from "./saved-read";

const conflict = (code: string) => new ApiError("CONFLICT", { details: [{ path: [], code }] });

type Db = Prisma.TransactionClient;
export async function withItemLock<T, P extends ItemParent>(
  principal: Principal,
  workspace: string,
  projectId: string,
  parent: P,
  action: (db: Db, scope: Scope & P, context: Context) => Promise<T>,
  change = true,
) {
  return getDb().$transaction(async (db) => {
    const context = await lockConnectionProject(db, principal, workspace, projectId, undefined, {
      parent,
      change,
    });
    const result = await action(db, { ...parent, ...context.scope }, context);
    await context.checkExpiry();
    return result;
  });
}

export function itemRights({ project, team, canChange, connectorOwner, slot }: Context) {
  if (!team) return undefined;
  const canRemove = canChange && !project.archivedAt;
  return {
    canRemove,
    canAdd:
      canRemove &&
      connectorOwner &&
      slot?.binding === "app" &&
      !slot.accessLost &&
      configuredApp()?.appId === slot.appId &&
      slot.revision < 2147483647,
  };
}

export function requirePersonalPilot(context: Context) {
  if (context.team) throw conflict("github_connection_changed");
}

type Scope = { workspaceId: string; projectId: string };
type Item = { kind: "PR"; number: number } | GitHubAttachmentTarget;
type Kind = Item["kind"];
const permissions: Record<Kind, Permission> = {
  PR: "pull_requests",
  ISSUE: "issues",
  BRANCH: "contents",
  COMMIT: "contents",
};
const accessLost = (kind: Kind) => "github_" + kind.toLowerCase() + "_access_lost";
const permissionMissing = (kind: Kind) => "github_" + kind.toLowerCase() + "_permission";
const unavailable = (kind: Kind) =>
  kind === "PR" ? "github_pr_unavailable" : "github_attachment_unavailable";

export function savedCandidate(
  slot: Saved,
  project: { archivedAt: Date | null },
  revision: number,
) {
  if (project.archivedAt) throw conflict("github_archived");
  if (revision !== slot.revision) throw conflict("github_revision");
  return slot;
}

export function canOpenSaved(
  slot: Saved,
  connectorOwner: boolean,
  kind: Kind,
  row: { repositoryId: string | null; accountId: string | null },
  purpose: "list" | "open",
) {
  return (
    connectorOwner &&
    configuredApp()?.appId === slot.appId &&
    !slot.accessLost &&
    slot.revision < 2147483647 &&
    !!githubRepositoryUrl(slot.name, slot.url) &&
    row.repositoryId === slot.repositoryId &&
    row.accountId === slot.accountId &&
    (purpose === "open" ||
      !hasSnapshot(slot) ||
      hasPermission(slot.listPermissions, permissions[kind]))
  );
}

async function lookup(source: VerifiedRepository, item: Item, open: boolean) {
  return item.kind === "PR"
    ? verifyGitHubPullRequest(source, item.number, open)
    : verifyGitHubAttachment(source, item);
}
type Verified = Extract<Awaited<ReturnType<typeof lookup>>, { status: "selected" | "verified" }>;

async function accessFor(
  principal: Principal,
  original: Saved,
  initial: Context,
  kind: Kind,
  operation: SavedOperation,
  open?: OpenItem,
) {
  const { workspaceId, projectId } = original;
  if (kind === "PR" && !open) await limitRequestsPerMinute("github|link|" + principal.userId, 20);
  const context = await readContext(principal, workspaceId, projectId, {
    item: open,
    request: initial.request,
  });
  requireConnector(context, initial);
  return savedAccess(context, accessLost(kind), { original, open, operation });
}

function confirmed(result: Awaited<ReturnType<typeof lookup>>, kind: Kind): Verified {
  if (result.status === "selected" || result.status === "verified") return result;
  if (result.status === "permission_missing") throw conflict(permissionMissing(kind));
  throw conflict(unavailable(kind));
}

export async function openSavedItem<T>(
  principal: Principal,
  original: Saved,
  initial: Context,
  open: OpenItem,
  item: Item,
  finish: (verified: Verified, operation: SavedOperation) => T,
) {
  const operation = new SavedOperation("item");
  const access = await accessFor(principal, original, initial, item.kind, operation, open);
  return readSaved(
    access,
    accessLost(item.kind),
    permissions[item.kind],
    (source) => lookup(source, item, true),
    (result) => finish(confirmed(result, item.kind), access.operation),
    { unavailable: unavailable(item.kind), permissionMissing: permissionMissing(item.kind) },
  ).finally(() => operation.report());
}

export async function createSavedItem<T>(
  principal: Principal,
  original: Saved,
  initial: Context,
  item: Item,
  local: (db: Db, scope: Scope, verified?: Verified) => Promise<T | undefined>,
  insert: (db: Db, scope: Scope, verified: Verified) => Promise<T>,
) {
  const operation = new SavedOperation("item");
  const lock = (db: Db) =>
    lockConnectionProject(
      db,
      principal,
      original.workspaceId,
      original.projectId,
      undefined,
      initial.request,
    );
  try {
    const access = await accessFor(principal, original, initial, item.kind, operation);
    return await readSaved(
      access,
      accessLost(item.kind),
      permissions[item.kind],
      (source) => {
        requireWritableRepositoryOwner(source.name);
        return lookup(source, item, false);
      },
      async (result) => {
        const verified = confirmed(result, item.kind);
        return getDb().$transaction(async (db) => {
          const current = await lock(db);
          const { scope, project, checkTime } = current;
          const previous = await local(db, scope, verified);
          if (previous) return previous;
          requireConnector(current, access.first);
          const { slot } = access.validate(current.slot, project, access.first.slot);
          async function checkAge() {
            const sent = performance.now();
            // The project lock does not block a webhook during the insert.
            const [clock] = await db.$queryRaw<{ now: Date; recheckAt: Date | null }[]>`
              SELECT clock_timestamp() AS now, (
                SELECT "recheckAt" FROM "ProjectGitHubRepository"
                WHERE "workspaceId" = ${scope.workspaceId}::uuid AND "projectId" = ${scope.projectId}::uuid
              ) AS "recheckAt"`;
            const started = checkTime(clock!.now);
            if (!fresh({ slot: { ...slot, recheckAt: clock!.recheckAt }, started, sent }))
              throw new Expired();
            if (!hasPermission(slot.listPermissions!, permissions[item.kind])) {
              access.operation.failure("permission_missing");
              throw conflict(permissionMissing(item.kind));
            }
          }
          await checkAge();
          const receipt = await insert(db, scope, verified);
          // The INSERT itself can wait for a foreign key or a table lock.
          // On expiry roll it back before the bounded repeat outside this transaction.
          await checkAge();
          return receipt;
        });
      },
      {
        unavailable: unavailable(item.kind),
        permissionMissing: permissionMissing(item.kind),
        create: true,
      },
    );
  } catch (error) {
    // Another request can commit the receipt during any check or lookup.
    let receipt;
    try {
      receipt = await getDb().$transaction(async (db) => {
        const { scope } = await lock(db);
        return local(db, scope);
      });
    } catch (readError) {
      if (readError instanceof ApiError && readError.code !== "INTERNAL_ERROR") throw readError;
      getLogger({ bindRequest: false }).error(
        { event: "github.receipt_read_failed", error: reduceLogArg(readError) },
        "GitHub receipt read failed",
      );
      throw error;
    }
    if (!receipt) throw error;
    operation.pending = undefined;
    return receipt;
  } finally {
    operation.report();
  }
}
