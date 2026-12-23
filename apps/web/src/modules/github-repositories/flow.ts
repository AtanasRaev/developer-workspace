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
  type Permission,
  type Target,
} from "./app-provider";
import { slotSelect, type Slot } from "./connection";

const conflict = (code = "github_connection_changed") =>
  new ApiError("CONFLICT", { details: [{ path: [], code }] });
const hash = (state: string) => createHash("sha256").update(state).digest("hex");
type Scope = { workspaceId: string; projectId: string };
const select = {
  ...slotSelect,
  installationId: true,
  accountId: true,
  accountType: true,
  githubUserId: true,
  visibility: true,
};
type Saved = Prisma.ProjectGitHubRepositoryGetPayload<{ select: typeof select }>;
function session(principal: Principal): asserts principal is SessionPrincipal {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
}

export function appState(slot: Slot, userId: string, archived = false): GitHubRepositoryState {
  const available = configuredApp()?.appId === slot.appId;
  const canCheck =
    available && !archived && slot.connectedBy === userId && slot.revision < 2147483647;
  function availability(permission: Permission) {
    if (!canCheck || slot.listPermissions === null) return "unknown";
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
  const checkExpiry: CheckExpiry = async (flowExpiry) => {
    const now = await databaseTime(db);
    if (!login || login.expiresAt <= now) throw new ApiError("UNAUTHENTICATED");
    if (flowExpiry && flowExpiry <= now) throw conflict();
    return now;
  };
  await checkExpiry();
  return { scope: { workspaceId, projectId }, project, checkExpiry };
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
) {
  return getDb().$transaction(async (db) => {
    const { scope, project, checkExpiry } = await lockConnectionProject(
      db,
      principal,
      requested,
      projectId,
    );
    const app = requireApp();
    if (project.archivedAt) throw conflict("github_archived");
    const slot = await db.projectGitHubRepository.findUnique({
      where: { workspaceId_projectId: scope },
      select,
    });
    if (slot?.revision === 2147483647) throw conflict("github_revision");
    const result = await run(db, scope, slot, app, checkExpiry);
    return { value: result, at: await checkExpiry() };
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
  const db = getDb();
  const { workspaceId } = await requirePersonalWorkspaceOwner(principal, workspace);
  const app = requireApp();
  const owner = personalOwnerFilter(principal.userId);
  // This snapshot decides the response. Sign-out commits after statement start are later events.
  const [row] = await db.$queryRaw<
    { archivedAt: Date | null; id: string | null; result: unknown }[]
  >`
    SELECT p."archivedAt", f.id, f.result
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
  if (!row.id) return { status: "expired" };
  if (!row.result) return { status: "pending" };
  return GitHubFlow.parse({ ...Object(row.result), flowId: row.id, installUrl: app.installUrl });
}

export async function writeFlow(
  principal: Principal,
  workspace: string,
  project: string,
  input: GitHubFlowWrite,
) {
  session(principal);
  await requirePersonalWorkspaceOwner(principal, workspace);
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
    return started.value;
  }
  const { repositoryId, flowId: id } = input;
  const selection = async (
    db: Prisma.TransactionClient,
    scope: Scope,
    slot: Saved | null,
    app: App,
    checkExpiry: CheckExpiry,
  ) => {
    const revision = slot?.revision ?? 0;
    if (slot?.binding) throw conflict();
    const flow = await lockFlow(db, scope, principal, app, revision, id, null, checkExpiry);
    const result = GitHubDiscovery.safeParse(flow.result);
    if (!result.success) throw conflict();
    const candidate = result.data.candidates.find((c) => c.repositoryId === repositoryId);
    if (!candidate) throw conflict();
    return {
      target: { ...candidate, githubUserId: result.data.githubUserId },
      app,
      revision,
      expiresAt: flow.expiresAt,
    };
  };
  const { value: before } = await locked(principal, workspace, project, selection);
  const verified = await verifyAccess(before.app, before.target);
  if (verified.status === "unavailable") throw new ApiError("SERVICE_UNAVAILABLE");
  if (verified.status === "lost") throw conflict("github_" + verified.reason);
  try {
    const chosen = await locked(
      principal,
      workspace,
      project,
      async (db, scope, slot, app, checkExpiry) => {
        const current = await selection(db, scope, slot, app, checkExpiry);
        const { target } = current;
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
          revision: current.revision + 1,
          githubLogin: verified.githubLogin,
          repositoryRole: verified.repositoryRole,
          listPermissions: verified.listPermissions,
          name: verified.name,
          url: verified.url,
          verifiedAt: await databaseTime(db),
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
    return chosen.value;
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

const maxAge = 10 * 60_000;

export function fresh(verifiedAt: Date, now: Date) {
  const age = now.getTime() - verifiedAt.getTime();
  return age >= 0 && age < maxAge;
}

export function savedAccess(
  principal: Principal,
  workspace: string,
  project: string,
  revision: number,
  accessLost?: string,
) {
  session(principal);
  function target(slot: Saved | null, app: App) {
    if (
      slot?.revision !== revision ||
      slot.binding !== "app" ||
      slot.connectedBy !== principal.userId ||
      slot.appId !== app.appId
    )
      throw conflict("github_binding_unavailable");
    if (accessLost && slot.accessLost) throw conflict(accessLost);
    return {
      verifiedAt: slot.verifiedAt!,
      identity: {
        installationId: Number(slot.installationId),
        accountId: Number(slot.accountId),
        accountType: slot.accountType as Target["accountType"],
        visibility: slot.visibility as Target["visibility"],
        repositoryId: Number(slot.repositoryId),
        githubUserId: Number(slot.githubUserId),
      } satisfies Target,
    };
  }

  const snapshot = async () => {
    const { value, at } = await locked(
      principal,
      workspace,
      project,
      async (_db, _scope, slot, app) => ({
        app,
        ...target(slot, app),
      }),
    );
    return { ...value, started: at };
  };
  type Snapshot = Awaited<ReturnType<typeof snapshot>>;

  const check = async (before: Snapshot) => {
    const result = await verifyAccess(before.app, before.identity);
    if (result.status === "unavailable") throw new ApiError("SERVICE_UNAVAILABLE");
    const { value } = await locked(
      principal,
      workspace,
      project,
      async (db, scope, slot, app, clock) => {
        const current = target(slot, app);
        if (
          JSON.stringify(current.identity) !== JSON.stringify(before.identity) ||
          current.verifiedAt.getTime() !== before.verifiedAt.getTime()
        )
          throw conflict();
        // Start the ten-minute interval before contacting GitHub. A wait for
        // the project lock must never extend the lifetime of a check.
        const automatic = accessLost !== undefined;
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
                verifiedAt: automatic ? before.started : await databaseTime(db),
              }
            : {
                accessLost: true,
                url: null,
                lossReason: result.reason,
                ...("visibility" in result ? { visibility: result.visibility } : {}),
              };
        const saved = await db.projectGitHubRepository.update({
          where: { workspaceId_projectId: scope },
          data: {
            ...data,
            revision: automatic && result.status === "verified" ? revision : revision + 1,
          },
          select: slotSelect,
        });
        if (automatic && result.status === "verified" && !fresh(before.started, await clock()))
          throw conflict();
        return saved;
      },
    );
    return value;
  };
  return { snapshot, check };
}

export async function checkApp(
  principal: Principal,
  workspace: string,
  project: string,
  revision: number,
) {
  session(principal);
  await limit(principal, "check");
  const access = savedAccess(principal, workspace, project, revision);
  return { state: appState(await access.check(await access.snapshot()), principal.userId) };
}
