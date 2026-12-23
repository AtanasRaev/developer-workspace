import "server-only";
import {
  GitContext,
  githubPullRequestUrl,
  githubRepositoryUrl,
  ProjectIdParams,
  type CompletedTimerSessionItem,
  type CompletedTimerSessionQuery,
  type CreateConnectedPullRequestLinkInput,
} from "@devws/contracts";
import type { Prisma } from "@/generated/prisma/client";
import { decodeCursor, encodeCursor } from "@/lib/api/cursor";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { requirePersonalWorkspaceOwner, type Principal } from "@/modules/workspaces/authorization";
import { requireWorkspaceOwner } from "@/modules/workspaces/team-owner";
import { requireGitHubPullRequestConnection } from ".";
import { requireWritableRepositoryOwner, resolveGitHubConnection } from "./connection";
import { savedSelect, type Saved } from "./read-context";
import { canOpenSaved, createSavedItem, openSavedItem, savedCandidate } from "./items";
import { getGitHubPilot, verifyGitHubPullRequest, verifyGitHubRepository } from "./provider";

type Scope = { workspaceId: string; projectId: string };
type ProjectState = { archivedAt: Date | null };

const pageSize = 20;
const conflict = (code: string) => new ApiError("CONFLICT", { details: [{ path: [], code }] });

async function authorize(
  db: Prisma.TransactionClient,
  principal: Principal,
  workspaceId: string,
  projectId: string,
): Promise<Scope> {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  const access = await requirePersonalWorkspaceOwner(principal, workspaceId, db);
  if (!ProjectIdParams.shape.projectId.safeParse(projectId).success)
    throw new ApiError("NOT_FOUND");
  return { workspaceId: access.workspaceId, projectId };
}

function slotKey(scope: Scope) {
  return { workspaceId_projectId: { workspaceId: scope.workspaceId, projectId: scope.projectId } };
}

type SessionLink = { repositoryId: string; accountId: string | null; connectionId: string | null };

function matchesPilot(link: SessionLink, accountId: number) {
  return link.connectionId === null || link.accountId === String(accountId);
}

function canOpenLink(
  principal: Principal,
  slot: Saved,
  link: SessionLink,
  purpose: "list" | "open",
) {
  // A legacy pilot receipt predates the account column.
  const pilot =
    link.accountId === null && link.connectionId === null ? getGitHubPilot(slot.workspaceId) : null;
  const accountId =
    link.accountId ??
    (pilot && String(pilot.binding.repositoryId) === link.repositoryId
      ? String(pilot.binding.accountId)
      : null);
  return canOpenSaved(
    slot,
    principal,
    "PR",
    { repositoryId: link.repositoryId, accountId },
    purpose,
  );
}

export function listCompletedTimerSessions(
  principal: Principal,
  workspaceId: string,
  projectId: string,
  query: CompletedTimerSessionQuery,
) {
  return getDb().$transaction(
    async (db) => {
      if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
      const owner = await requireWorkspaceOwner(db, principal, workspaceId);
      if (!ProjectIdParams.shape.projectId.safeParse(projectId)) throw new ApiError("NOT_FOUND");
      const scope = { workspaceId: owner.workspaceId, projectId };
      const project = await db.project.findUnique({
        where: { workspaceId_id: { workspaceId: scope.workspaceId, id: projectId } },
        select: { archivedAt: true, githubRepository: { select: savedSelect } },
      });
      if (!project) throw new ApiError("NOT_FOUND");

      let boundary: Prisma.CompletedTimerSessionWhereInput = {};
      if (query.cursor !== undefined) {
        const id = decodeCursor(query.cursor);
        const after = await db.completedTimerSession.findUnique({
          where: { ...scope, id },
          select: { stoppedAt: true },
        });
        if (!after) {
          throw new ApiError("VALIDATION_ERROR", {
            details: [{ path: ["cursor"], code: "invalid_cursor" }],
          });
        }
        boundary = {
          OR: [
            { stoppedAt: { lt: after.stoppedAt } },
            { stoppedAt: after.stoppedAt, id: { lt: id } },
          ],
        };
      }

      const slot = owner.type === "PERSONAL" ? project.githubRepository : null;
      const pilot = slot && resolveGitHubConnection(scope.workspaceId, slot).connection;
      const available = !!pilot && githubRepositoryUrl(slot.name, slot.url) !== null;
      const rows = await db.completedTimerSession.findMany({
        where: { ...scope, ...boundary },
        orderBy: [{ stoppedAt: "desc" }, { id: "desc" }],
        take: pageSize + 1,
        select: {
          id: true,
          stoppedAt: true,
          startRequest: { select: { gitCheckoutState: true, gitBranch: true } },
          pullRequests: {
            where: { removedAt: null },
            take: 1,
            select: {
              id: true,
              repositoryId: true,
              repositoryName: true,
              number: true,
              connectionId: true,
              accountId: true,
            },
          },
        },
      });
      const page = rows.slice(0, pageSize);
      const pageLinks = page.flatMap((row) => row.pullRequests);
      const links = pageLinks.filter((link) => link.connectionId === null);
      const appLinks = pageLinks.filter((link) => link.connectionId !== null);
      const appFacts = appLinks.length
        ? await db.gitHubAppPullRequestMerge.findMany({
            where: {
              ...scope,
              OR: appLinks.map(({ repositoryId, number }) => ({ repositoryId, number })),
            },
            select: { repositoryId: true, number: true, accountId: true, mergedAt: true },
          })
        : [];
      const merges = links.length
        ? await db.gitHubPullRequestMerge.findMany({
            where: {
              ...scope,
              OR: links.map(({ repositoryId, number }) => ({ repositoryId, number })),
            },
            select: {
              repositoryId: true,
              number: true,
              mergedAt: true,
              receivedAt: true,
              readyAt: true,
            },
          })
        : [];
      const mergeFacts = new Map(
        merges.map((merge) => [`${merge.repositoryId}/${merge.number}`, merge]),
      );
      const [clock] = merges.some(({ readyAt }) => readyAt === null)
        ? await db.$queryRaw<{ delayedBefore: Date }[]>`
            SELECT CURRENT_TIMESTAMP - interval '2 hours' AS "delayedBefore"
          `
        : [];
      const items: CompletedTimerSessionItem[] = page.map((row) => {
        const { gitCheckoutState, gitBranch } = row.startRequest;
        const gitContext =
          GitContext.safeParse({
            state: gitCheckoutState,
            ...(gitBranch === null ? {} : { branch: gitBranch }),
          }).data ?? null;
        const link = row.pullRequests[0];
        const merge =
          link?.connectionId === null
            ? mergeFacts.get(`${link.repositoryId}/${link.number}`)
            : undefined;
        const appMerge = link?.connectionId
          ? appFacts.find(
              (fact) =>
                fact.repositoryId === link.repositoryId &&
                fact.number === link.number &&
                fact.accountId === link.accountId,
            )
          : undefined;
        let mergeStatus: NonNullable<CompletedTimerSessionItem["pullRequest"]>["mergeStatus"] =
          appMerge ? "merged" : null;
        if (merge) {
          if (merge.readyAt) mergeStatus = "merged";
          else
            mergeStatus = clock && merge.receivedAt < clock.delayedBefore ? "delayed" : "pending";
        }
        return {
          id: row.id,
          stoppedAt: row.stoppedAt.toISOString(),
          gitContext,
          pullRequest: link
            ? {
                id: link.id,
                repositoryName: link.repositoryName,
                number: Number(link.number),
                canOpen:
                  slot?.binding === "app"
                    ? canOpenLink(principal, slot, link, "list")
                    : available &&
                      link.repositoryId === slot.repositoryId &&
                      matchesPilot(link, pilot.binding.accountId),
                mergedAt: merge?.readyAt
                  ? merge.mergedAt.toISOString()
                  : (appMerge?.mergedAt.toISOString() ?? null),
                mergeStatus,
              }
            : null,
        };
      });
      return {
        items,
        pagination: {
          nextCursor: rows.length > pageSize ? encodeCursor(items[pageSize - 1]!.id) : null,
        },
        connectionRevision:
          project.archivedAt === null && available ? (slot?.revision ?? null) : null,
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

function writeAssociation<T>(
  principal: Principal,
  workspaceId: string,
  projectId: string,
  sessionId: string,
  write: (
    db: Prisma.TransactionClient,
    scope: Scope & { sessionId: string },
    project: ProjectState,
  ) => Promise<T>,
) {
  return getDb().$transaction(async (db) => {
    const scope = await authorize(db, principal, workspaceId, projectId);
    // Take the same project lock as repository writes and archive. Do not lock the workspace.
    const [project] = await db.$queryRaw<ProjectState[]>`
      SELECT "archivedAt" FROM "Project"
      WHERE "workspaceId" = ${scope.workspaceId}::uuid AND "id" = ${projectId}::uuid
      FOR NO KEY UPDATE
    `;
    if (!project) throw new ApiError("NOT_FOUND");
    await authorize(db, principal, scope.workspaceId, projectId);
    const session = await db.completedTimerSession.findUnique({
      where: { ...scope, id: sessionId },
      select: { id: true },
    });
    if (!session) throw new ApiError("NOT_FOUND");
    return write(db, { ...scope, sessionId: session.id }, project);
  });
}

function receipt(link: { id: string; connectionRevision: number }) {
  return { id: link.id, revision: link.connectionRevision };
}

export async function createCompletedSessionAssociation(
  principal: Principal,
  workspaceId: string,
  projectId: string,
  sessionId: string,
  { number, connectionRevision, creationKey }: CreateConnectedPullRequestLinkInput,
) {
  async function replay(db: Prisma.TransactionClient, scope: Scope & { sessionId: string }) {
    const original = await db.completedTimerSessionPullRequest.findFirst({
      where: { ...scope, creationKey },
    });
    if (original) {
      if (
        original.number !== BigInt(number) ||
        original.connectionRevision !== connectionRevision
      ) {
        throw conflict("link_creation_key_reused");
      }
      if (original.removedAt) throw conflict("link_create_removed");
      return { replay: receipt(original) } as const;
    }
  }
  async function capacity(db: Prisma.TransactionClient, scope: Scope & { sessionId: string }) {
    const active = await db.completedTimerSessionPullRequest.findFirst({
      where: { ...scope, removedAt: null },
      select: { id: true },
    });
    if (active) throw conflict("session_pr_exists");
  }
  function save(
    db: Prisma.TransactionClient,
    scope: Scope & { sessionId: string },
    repositoryName: string,
    repositoryId: string,
    accountId: string,
    connectionId: string | null,
  ) {
    requireWritableRepositoryOwner(repositoryName);
    return db.completedTimerSessionPullRequest
      .create({
        data: {
          ...scope,
          repositoryId,
          accountId,
          connectionId,
          repositoryName,
          number: BigInt(number),
          connectionRevision,
          creationKey,
        },
      })
      .then(receipt);
  }
  async function check(
    db: Prisma.TransactionClient,
    scope: Scope & { sessionId: string },
    project: ProjectState,
  ) {
    const previous = await replay(db, scope);
    if (previous) return previous;
    const slot = await db.projectGitHubRepository.findUnique({
      where: slotKey(scope),
      select: savedSelect,
    });
    if (slot?.binding === "app") {
      await capacity(db, scope);
      return { saved: savedCandidate(slot, project, connectionRevision) };
    }
    const pilot = requireGitHubPullRequestConnection(
      scope.workspaceId,
      project,
      slot,
      connectionRevision,
    );
    await capacity(db, scope);
    return { pilot } as const;
  }

  const original = await writeAssociation(principal, workspaceId, projectId, sessionId, check);
  if ("replay" in original) return original.replay;
  if (original.saved) {
    const { repositoryId, accountId, connectionId } = original.saved;
    return createSavedItem(
      principal,
      original.saved,
      { kind: "PR", number },
      async (db, scope, verified) => {
        const session = await db.completedTimerSession.findUnique({
          where: { ...scope, id: sessionId },
          select: { id: true },
        });
        if (!session) throw new ApiError("NOT_FOUND");
        const parent = { ...scope, sessionId };
        const previous = await replay(db, parent);
        if (previous) return previous.replay;
        if (verified) await capacity(db, parent);
      },
      (db, scope, verified) =>
        save(
          db,
          { ...scope, sessionId },
          verified.repositoryName,
          repositoryId!,
          accountId!,
          connectionId,
        ),
    );
  }
  const result = await verifyGitHubPullRequest(original.pilot, number);
  return writeAssociation(
    principal,
    workspaceId,
    projectId,
    sessionId,
    async (db, scope, project) => {
      const current = await check(db, scope, project);
      if ("replay" in current) return current.replay;
      if (current.pilot?.fingerprint !== original.pilot.fingerprint) {
        throw conflict("github_binding_unavailable");
      }
      if (result.status === "permission_missing") throw conflict("github_pr_permission");
      if (result.status === "access_lost") throw conflict("github_pr_access_lost");
      if (result.status === "unavailable") throw conflict("github_pr_unavailable");
      if (result.status !== "selected") throw new ApiError("SERVICE_UNAVAILABLE");
      return save(
        db,
        scope,
        result.repositoryName,
        String(current.pilot.binding.repositoryId),
        String(current.pilot.binding.accountId),
        null,
      );
    },
  );
}

export function removeCompletedSessionAssociation(
  principal: Principal,
  workspaceId: string,
  projectId: string,
  sessionId: string,
  associationId: string,
) {
  return writeAssociation(
    principal,
    workspaceId,
    projectId,
    sessionId,
    async (db, scope, project) => {
      const link = await db.completedTimerSessionPullRequest.findFirst({
        where: { ...scope, id: associationId },
      });
      if (!link) throw new ApiError("NOT_FOUND");
      if (link.removedAt) return receipt(link);
      if (project.archivedAt) throw conflict("github_archived");
      await db.completedTimerSessionPullRequest.update({
        where: { id: link.id },
        data: { removedAt: new Date() },
      });
      return receipt(link);
    },
  );
}

export async function resolveCompletedSessionPullRequest(
  principal: Principal,
  workspaceId: string,
  projectId: string,
  sessionId: string,
  associationId: string,
): Promise<string> {
  const readContext = () =>
    getDb().$transaction(
      async (db) => {
        const scope = await authorize(db, principal, workspaceId, projectId);
        const link = await db.completedTimerSessionPullRequest.findUnique({
          where: { ...scope, sessionId, id: associationId, removedAt: null },
          select: { repositoryId: true, number: true, accountId: true, connectionId: true },
        });
        if (!link) throw new ApiError("NOT_FOUND");
        const slot = await db.projectGitHubRepository.findUnique({
          where: slotKey(scope),
          select: savedSelect,
        });
        if (slot?.binding === "app") {
          if (!canOpenLink(principal, slot, link, "open"))
            throw conflict("github_connection_changed");
          return { link, saved: slot };
        }
        const pilot = resolveGitHubConnection(scope.workspaceId, slot).connection;
        if (
          !slot ||
          !pilot ||
          !githubRepositoryUrl(slot.name, slot.url) ||
          link.repositoryId !== slot.repositoryId ||
          !matchesPilot(link, pilot.binding.accountId)
        ) {
          throw conflict("github_connection_changed");
        }
        return { link, pilot, revision: slot.revision };
      },
      { isolationLevel: "RepeatableRead" },
    );

  const previous = await readContext();
  if (previous.saved) {
    const number = Number(previous.link.number);
    return openSavedItem(
      principal,
      previous.saved,
      { link: true, sessionId, id: associationId },
      { kind: "PR", number },
      (result) => {
        const url = githubPullRequestUrl(result.repositoryName, number);
        if (!url) throw new ApiError("SERVICE_UNAVAILABLE");
        return url;
      },
    );
  }
  // Resolve only when the owner opens the link. Verify the repository, including for closed PRs.
  const current = await verifyGitHubRepository(previous.pilot);
  const latest = await readContext();
  if (
    latest.revision !== previous.revision ||
    latest.pilot?.fingerprint !== previous.pilot.fingerprint
  ) {
    throw conflict("github_revision");
  }
  if (current.status === "access_lost") throw conflict("github_pr_access_lost");
  if (current.status === "temporary_failure") throw new ApiError("SERVICE_UNAVAILABLE");
  const url = githubPullRequestUrl(current.name, Number(latest.link.number));
  if (!url) throw new ApiError("SERVICE_UNAVAILABLE");
  return url;
}
