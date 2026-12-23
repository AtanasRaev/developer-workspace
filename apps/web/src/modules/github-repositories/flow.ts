import "server-only";
import { createHash, randomBytes } from "node:crypto";
import {
  GitHubFlow,
  GitHubDiscovery,
  ProjectIdParams,
  GitHubRepositoryName,
  githubRepositoryUrl,
  type GitHubCallback,
  type GitHubFlowWrite,
  type GitHubRepositoryState,
} from "@devws/contracts";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { limitRequestsPerMinute } from "@/lib/api/rate-limit";
import { getDb } from "@/lib/db";
import { getAuthEnv } from "@/lib/env/server";
import { getLogger } from "@/lib/logger";
import { isUniqueViolation } from "@/lib/prisma-errors";
import {
  personalOwnerFilter,
  requirePersonalWorkspaceOwner,
  type Principal,
  type SessionPrincipal,
} from "@/modules/workspaces/authorization";
import { authorizeUrl, configuredApp, requireApp, type App } from "./app";
import {
  discover,
  hasPermission,
  verifyAccess,
  SavedOperation,
  type Permission,
  type Target,
} from "./app-provider";
import { readContext, savedSelect, type Context, type Saved, type OpenItem } from "./read-context";
import { slotSelect, type Slot } from "./connection";

const conflict = (code = "github_connection_changed") =>
  new ApiError("CONFLICT", { details: [{ path: [], code }] });
const hash = (state: string) => createHash("sha256").update(state).digest("hex");
type Scope = { workspaceId: string; projectId: string };
function session(principal: Principal): asserts principal is SessionPrincipal {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
}

export function appState(slot: Slot, userId: string, archived = false): GitHubRepositoryState {
  const available = configuredApp()?.appId === slot.appId;
  const canCheck =
    available && !archived && slot.connectedBy === userId && slot.revision < 2147483647;
  function availability(permission: Permission) {
    if (!canCheck || !hasSnapshot(slot)) return "unknown";
    return hasPermission(slot.listPermissions, permission) ? "available" : "permission_missing";
  }
  const name = GitHubRepositoryName.safeParse(slot.name).data ?? null;
  return {
    revision: slot.revision,
    canVerify: false,
    capabilities: {
      canCheck,
      pullRequests: availability("pull_requests"),
      branches: availability("contents"),
      commits: availability("contents"),
      issues: availability("issues"),
    },
    name,
    status: !available ? "binding_changed" : slot.accessLost ? "access_lost" : "verified",
    url: available && !slot.accessLost ? githubRepositoryUrl(name, slot.url) : null,
    lossReason: slot.lossReason as GitHubRepositoryState["lossReason"],
    verifiedAt: slot.verifiedAt?.toISOString() ?? null,
  };
}

async function databaseTime(db: Prisma.TransactionClient) {
  const [clock] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  if (!clock) throw new ApiError("INTERNAL_ERROR");
  return clock.now;
}

type CheckExpiry = (flowExpiry?: Date) => Promise<Date>;

// The project lock serializes changes. Take the flow lock last, then read the clock.
async function lockFlow(
  db: Prisma.TransactionClient,
  scope: Scope,
  principal: SessionPrincipal,
  app: App,
  revision: number,
  id: string,
  stateHash: string | null,
  checkExpiry: CheckExpiry,
) {
  const [flow] = await db.$queryRaw<{ expiresAt: Date; result: unknown }[]>`
    SELECT "expiresAt", result FROM "GitHubConnectionFlow"
    WHERE id=${id}::uuid AND "workspaceId"=${scope.workspaceId}::uuid AND "projectId"=${scope.projectId}::uuid
      AND "sessionId"=${principal.sessionId}::uuid AND "userId"=${principal.userId}::uuid
      AND "appId"=${app.appId} AND revision=${revision} AND "stateHash" IS NOT DISTINCT FROM ${stateHash}
    FOR UPDATE`;
  if (!flow) throw conflict();
  await checkExpiry(flow.expiresAt);
  return flow;
}

// Acquire locks in the same order as time writes and archive. Check the
// session clock after any wait, including a wait for the project.
export async function lockConnectionProject(
  db: Prisma.TransactionClient,
  principal: Principal,
  requested: string,
  projectId: string,
) {
  session(principal);
  const { workspaceId } = await requirePersonalWorkspaceOwner(principal, requested, db);
  if (!ProjectIdParams.shape.projectId.safeParse(projectId).success)
    throw new ApiError("NOT_FOUND");
  await db.$queryRaw`SELECT id FROM "Workspace" WHERE id=${workspaceId}::uuid FOR SHARE`;
  await db.$queryRaw`SELECT "userId" FROM "WorkspaceMember"
    WHERE "workspaceId"=${workspaceId}::uuid AND "userId"=${principal.userId}::uuid FOR SHARE`;
  const [login] = await db.$queryRaw<{ expiresAt: Date }[]>`SELECT "expiresAt" FROM "Session"
    WHERE id=${principal.sessionId}::uuid AND "userId"=${principal.userId}::uuid FOR SHARE`;
  const [project] = await db.$queryRaw<{ archivedAt: Date | null }[]>`
    SELECT "archivedAt" FROM "Project" WHERE "workspaceId"=${workspaceId}::uuid AND id=${projectId}::uuid FOR NO KEY UPDATE`;
  await requirePersonalWorkspaceOwner(principal, workspaceId, db);
  if (!project) throw new ApiError("NOT_FOUND");
  const checkTime = (now: Date, flowExpiry?: Date) => {
    if (!login || login.expiresAt <= now) throw new ApiError("UNAUTHENTICATED");
    if (flowExpiry && flowExpiry <= now) throw conflict();
    return now;
  };
  const checkExpiry: CheckExpiry = async (expiry) => checkTime(await databaseTime(db), expiry);
  await checkExpiry();
  return { scope: { workspaceId, projectId }, project, checkExpiry, checkTime };
}

async function locked<T>(
  principal: SessionPrincipal,
  requested: string,
  projectId: string,
  run: (
    db: Prisma.TransactionClient,
    scope: Scope,
    slot: Saved | null,
    app: App,
    checkExpiry: CheckExpiry,
  ) => Promise<T>,
  allowArchived = false,
) {
  return getDb().$transaction(async (db) => {
    const { scope, project, checkExpiry } = await lockConnectionProject(
      db,
      principal,
      requested,
      projectId,
    );
    const app = requireApp();
    if (!allowArchived && project.archivedAt) throw conflict("github_archived");
    const slot = await db.projectGitHubRepository.findUnique({
      where: { workspaceId_projectId: scope },
      select: savedSelect,
    });
    if (slot?.revision === 2147483647) throw conflict("github_revision");
    const result = await run(db, scope, slot, app, checkExpiry);
    await checkExpiry();
    return result;
  });
}

function limit(principal: SessionPrincipal, operation: string) {
  return limitRequestsPerMinute(`github|${operation}|${principal.userId}`, 10);
}

async function purgeExpiredFlows() {
  try {
    await getDb().$transaction(
      async (db) => {
        await db.$executeRaw`SET LOCAL statement_timeout = '200ms'`;
        await db.$executeRaw`DELETE FROM "GitHubConnectionFlow" WHERE id IN (
        SELECT id FROM "GitHubConnectionFlow" WHERE "expiresAt" <= statement_timestamp()
        ORDER BY "expiresAt" LIMIT 500 FOR UPDATE SKIP LOCKED
      )`;
      },
      { maxWait: 200, timeout: 400 },
    );
  } catch {
    try {
      getLogger({ bindRequest: false }).warn(
        { event: "github.flow_purge_failed" },
        "GitHub flow cleanup failed",
      );
    } catch {
      // Diagnostics must not change the result of a completed request.
    }
  }
}

export async function readFlow(
  principal: Principal,
  workspace: string,
  projectId: string,
): Promise<GitHubFlow> {
  session(principal);
  const { workspaceId } = await requirePersonalWorkspaceOwner(principal, workspace);
  const { row, app } = await flowSnapshot(principal, workspaceId, projectId);
  if (!row.id) return { status: "expired" };
  if (!row.result) return { status: "pending" };
  return GitHubFlow.parse({ ...Object(row.result), flowId: row.id, installUrl: app.installUrl });
}

async function flowSnapshot(principal: SessionPrincipal, workspaceId: string, projectId: string) {
  if (!ProjectIdParams.shape.projectId.safeParse(projectId).success)
    throw new ApiError("NOT_FOUND");
  const db = getDb();
  const app = requireApp();
  const owner = personalOwnerFilter(principal.userId);
  // This snapshot decides the response. Sign-out commits after statement start are later events.
  const [row] = await db.$queryRaw<
    {
      archivedAt: Date | null;
      id: string | null;
      result: unknown;
      started: Date;
      revision: number;
    }[]
  >`
    SELECT p."archivedAt", f.id, f.result, statement_timestamp() AS started, COALESCE(slot.revision,0) AS revision
    FROM "Project" p
    LEFT JOIN "ProjectGitHubRepository" slot
      ON slot."workspaceId" = p."workspaceId" AND slot."projectId" = p.id
    LEFT JOIN "GitHubConnectionFlow" f
      ON f."workspaceId" = p."workspaceId" AND f."projectId" = p.id
      AND f."userId" = ${principal.userId}::uuid AND f."sessionId" = ${principal.sessionId}::uuid
      AND f."appId" = ${app.appId} AND f."expiresAt" > statement_timestamp()
      AND slot.binding IS NULL AND f.revision = COALESCE(slot.revision, 0)
      AND EXISTS (
        SELECT FROM "Session" s
        WHERE s.id = f."sessionId" AND s."userId" = f."userId" AND s."expiresAt" > statement_timestamp()
      )
      AND EXISTS (
        SELECT FROM "Workspace" w JOIN "WorkspaceMember" m ON m."workspaceId" = w.id
        WHERE w.id = f."workspaceId" AND m."userId" = f."userId" AND m.role = ${owner.role}::"WorkspaceRole"
          AND w."ownerId" = ${owner.workspace.ownerId}::uuid AND w.type = ${owner.workspace.type}::"WorkspaceType"
      )
    WHERE p."workspaceId" = ${workspaceId}::uuid AND p.id = ${projectId}::uuid`;
  if (!row) throw new ApiError("NOT_FOUND");
  if (row.archivedAt) throw conflict("github_archived");
  return { row, app };
}

export async function writeFlow(
  principal: Principal,
  workspace: string,
  project: string,
  input: GitHubFlowWrite,
) {
  session(principal);
  const { workspaceId } = await requirePersonalWorkspaceOwner(principal, workspace);
  await limit(principal, input.action);
  if (input.action === "start") {
    const started = await locked(
      principal,
      workspace,
      project,
      async (db, scope, slot, app, checkExpiry) => {
        if (slot?.binding) throw conflict();
        const state = randomBytes(32).toString("base64url");
        const owner = { ...scope, userId: principal.userId };
        await db.gitHubConnectionFlow.deleteMany({
          where: owner,
        });
        const now = await checkExpiry();
        await db.gitHubConnectionFlow.create({
          data: {
            ...owner,
            sessionId: principal.sessionId,
            revision: slot?.revision ?? 0,
            appId: app.appId,
            stateHash: hash(state),
            expiresAt: new Date(now.getTime() + 600000),
          },
        });
        return { authorizeUrl: authorizeUrl(app, state) };
      },
    );
    await purgeExpiredFlows();
    return started;
  }
  const { repositoryId, flowId: id } = input;
  const selection = (value: unknown) => {
    const result = GitHubDiscovery.safeParse(value);
    if (!result.success) throw conflict();
    const candidate = result.data.candidates.find((c) => c.repositoryId === repositoryId);
    if (!candidate) throw conflict();
    return { ...candidate, githubUserId: result.data.githubUserId };
  };
  const { row, app: initialApp } = await flowSnapshot(principal, workspaceId, project);
  if (row.revision === 2147483647) throw conflict("github_revision");
  if (row.id !== id) throw conflict();
  const selected = selection(row.result);
  const operation = new SavedOperation();
  const verified = await verifyAccess(initialApp, selected, operation);
  operation.report();
  if (verified.status === "unavailable") throw new ApiError("SERVICE_UNAVAILABLE");
  if (verified.status === "lost") throw conflict("github_" + verified.reason);
  try {
    const chosen = await locked(
      principal,
      workspace,
      project,
      async (db, scope, slot, app, checkExpiry) => {
        if (
          slot?.binding ||
          (slot?.revision ?? 0) !== row.revision ||
          initialApp.appId !== app.appId
        )
          throw conflict();
        const current = await lockFlow(
          db,
          scope,
          principal,
          app,
          row.revision,
          id,
          null,
          checkExpiry,
        );
        const target = selection(current.result);
        if (JSON.stringify(target) !== JSON.stringify(selected)) throw conflict();
        const data = {
          binding: "app",
          appId: app.appId,
          installationId: String(target.installationId),
          accountId: String(target.accountId),
          accountType: target.accountType,
          visibility: target.visibility,
          githubUserId: String(target.githubUserId),
          connectedBy: principal.userId,
          repositoryId: String(repositoryId),
          revision: row.revision + 1,
          githubLogin: verified.githubLogin,
          repositoryRole: verified.repositoryRole,
          listPermissions: verified.listPermissions,
          name: verified.name,
          url: verified.url,
          verifiedAt: row.started,
          permissionsRevision: row.revision + 1,
          accessLost: false,
        };
        const saved = await db.projectGitHubRepository.upsert({
          where: { workspaceId_projectId: scope },
          create: { ...scope, ...data },
          update: data,
          select: slotSelect,
        });
        await db.gitHubConnectionFlow.deleteMany({ where: scope });
        await checkExpiry(current.expiresAt);
        return { state: appState(saved, principal.userId) };
      },
    );
    return chosen;
  } catch (error) {
    if (isUniqueViolation(error, "ProjectGitHubRepository_workspace_repository_key"))
      throw conflict("github_repository_already_connected");
    throw error;
  }
}

export function redirect(path: string) {
  return new Response(null, {
    status: 303,
    headers: {
      location: getAuthEnv().BETTER_AUTH_URL + path,
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    },
  });
}
export function setup() {
  requireApp();
  return redirect("/app");
}

export async function callback(principal: Principal, query: GitHubCallback) {
  session(principal);
  if (!!query.code === !!query.error) throw new ApiError("VALIDATION_ERROR");
  const app = requireApp();
  await limit(principal, "callback");
  const key = {
    stateHash: hash(query.state),
    sessionId: principal.sessionId,
    userId: principal.userId,
    appId: app.appId,
  };
  const flow = await getDb().gitHubConnectionFlow.findFirst({
    where: key,
    select: { workspaceId: true, projectId: true, id: true, revision: true },
  });
  if (!flow) throw conflict("github_flow_invalid");
  const { workspaceId, projectId, id, revision } = flow;
  const destination = (status: GitHubFlow["status"]) =>
    redirect(`/app/workspaces/${workspaceId}/projects/${projectId}?github=${status}`);
  const save = (result?: Awaited<ReturnType<typeof discover>>) =>
    getDb().$transaction(async (db) => {
      const { scope, project, checkExpiry } = await lockConnectionProject(
        db,
        principal,
        workspaceId,
        projectId,
      );
      if (app.appId !== requireApp().appId) throw conflict();
      const slot = await db.projectGitHubRepository.findUnique({
        where: { workspaceId_projectId: scope },
        select: { binding: true, revision: true },
      });
      const blocked = !!project.archivedAt || !!slot?.binding || revision !== (slot?.revision ?? 0);
      const current = await lockFlow(
        db,
        scope,
        principal,
        app,
        revision,
        id,
        result ? null : key.stateHash,
        checkExpiry,
      );
      await db.gitHubConnectionFlow.update({
        where: { id, ...scope },
        data: {
          stateHash: null,
          result: blocked ? { status: "failed", reason: "authorization" } : result,
        },
      });
      await checkExpiry(current.expiresAt);
      return !blocked;
    });
  if (!(await save())) return destination("failed");
  const result =
    query.error || !query.code
      ? ({
          status: "failed",
          reason: query.error === "access_denied" ? "denied" : "authorization",
        } as const)
      : await discover(app, query.state, query.code);
  if (!(await save(result))) return destination("failed");
  await purgeExpiredFlows();
  return destination(result.status);
}

export function hasSnapshot(
  slot: Slot,
): slot is Slot & { listPermissions: number; verifiedAt: Date } {
  return (
    slot.listPermissions !== null &&
    slot.permissionsRevision === slot.revision &&
    slot.verifiedAt !== null
  );
}

function identity(slot: Saved): Target {
  return {
    installationId: Number(slot.installationId),
    accountId: Number(slot.accountId),
    accountType: slot.accountType as Target["accountType"],
    visibility: slot.visibility as Target["visibility"],
    repositoryId: Number(slot.repositoryId),
    githubUserId: Number(slot.githubUserId),
  };
}

const margin = 10_000;
export function fresh({ slot, started, sent }: { slot: Saved; started: Date; sent: number }) {
  if (!hasSnapshot(slot) || (slot.recheckAt !== null && slot.verifiedAt <= slot.recheckAt))
    return false;
  const age = started.getTime() - slot.verifiedAt.getTime();
  return age >= 0 && age < 600_000 - margin && performance.now() - sent < margin;
}

// The caller checks the request revision once. Only checks of the same
// connection may change it while this request is in progress.
export function savedAccess(
  initial: Context,
  accessLost?: string,
  item?: { original: Saved; open?: OpenItem; operation: SavedOperation },
) {
  const { principal, workspaceId } = initial;
  const operation = item?.operation ?? new SavedOperation();
  const automatic = accessLost !== undefined;

  function binding(slot: Saved | null, app: App) {
    if (slot?.connectedBy !== principal.userId || slot.appId !== app.appId)
      throw conflict("github_binding_unavailable");
    return slot;
  }

  type Phase = "data" | "check" | "result";
  function validate(
    row: Saved | null,
    project: Context["project"],
    previous?: Saved,
    phase: Phase = "result",
  ) {
    const app = requireApp();
    if (phase !== "check" && !item?.open && project.archivedAt) throw conflict("github_archived");
    const slot = binding(row, app);
    if (slot.revision === 2147483647) throw conflict("github_revision");
    if (previous) sameConnection(slot, previous);
    if (accessLost && slot.accessLost) throw conflict(accessLost);
    return { app, slot };
  }

  // G1 prevents changes to the IDs of a bound connection. Account type and
  // visibility can still change. Only a verified revision can replace a success.
  function sameConnection(slot: Saved, previous: Saved) {
    if (
      slot.connectionId !== previous.connectionId ||
      slot.revision < previous.revision ||
      slot.accountType !== previous.accountType ||
      (!slot.accessLost && slot.visibility !== previous.visibility) ||
      (slot.revision !== previous.revision && !slot.accessLost && !hasSnapshot(slot))
    )
      throw conflict();
  }

  const first = { ...initial, ...validate(initial.slot, initial.project, item?.original) };
  const target = identity(first.slot);
  const projectId = first.slot.projectId;
  async function current(phase: Phase = "result") {
    const context = await readContext(
      principal,
      workspaceId,
      projectId,
      phase === "data",
      item?.open,
    );
    return { ...context, ...validate(context.slot, context.project, first.slot, phase) };
  }

  async function check(before: typeof first, permission?: Permission): Promise<Slot> {
    const previous = operation.pending;
    const result = await verifyAccess(before.app, identity(before.slot), operation);
    if (result.status === "unavailable") {
      await current();
      throw new ApiError("SERVICE_UNAVAILABLE");
    }
    if (
      result.status === "verified" &&
      permission &&
      !hasPermission(result.listPermissions, permission)
    )
      operation.failure("permission_missing");
    const value = await locked(
      principal,
      workspaceId,
      projectId,
      async (db, scope, row, app) => {
        const slot = binding(row, app);
        sameConnection(slot, before.slot);
        const competing =
          slot.revision !== before.slot.revision ||
          slot.verifiedAt!.getTime() !== before.slot.verifiedAt!.getTime();
        // Equal start times do not establish which check started first.
        if (competing && (slot.accessLost || slot.verifiedAt! >= before.started)) {
          operation.pending = previous;
          return slot.accessLost || result.status === "verified" ? slot : null;
        }
        const revision =
          automatic && result.status === "verified" ? slot.revision : slot.revision + 1;
        const data =
          result.status === "verified"
            ? {
                accessLost: false,
                lossReason: null,
                url: result.url,
                name: result.name,
                githubLogin: result.githubLogin,
                repositoryRole: result.repositoryRole,
                listPermissions: result.listPermissions,
                verifiedAt: before.started,
                permissionsRevision: revision,
              }
            : {
                accessLost: true,
                url: null,
                lossReason: result.reason,
                ...("visibility" in result ? { visibility: result.visibility } : {}),
              };
        return db.projectGitHubRepository.update({
          where: { workspaceId_projectId: scope },
          data: { ...data, revision },
          select: slotSelect,
        });
      },
      // An automatic check can update only the same connection after archive.
      automatic,
    );
    if (value) return value;
    if (operation.confirmationUsed) {
      operation.failure("check_race");
      throw new ApiError("SERVICE_UNAVAILABLE");
    }
    operation.confirmationUsed = true;
    return check(await current(automatic ? "check" : "result"), permission);
  }
  return { first, current, check, target, operation, validate };
}

export async function checkApp(context: Context) {
  const { principal } = context;
  await limit(principal, "check");
  const access = savedAccess(context);
  const slot = await access.check(access.first).finally(() => access.operation.report());
  return { state: appState(slot, principal.userId) };
}
