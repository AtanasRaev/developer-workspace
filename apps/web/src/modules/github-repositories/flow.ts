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
import { isUniqueViolation } from "@/lib/prisma-errors";
import {
  requirePersonalWorkspaceOwner,
  type Principal,
  type SessionPrincipal,
} from "@/modules/workspaces/authorization";
import { authorizeUrl, configuredApp, requireApp, type App } from "./app";
import { discover, verifyAccess, type Target } from "./app-provider";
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
  connectedBy: true,
  visibility: true,
};
type Saved = Prisma.ProjectGitHubRepositoryGetPayload<{ select: typeof select }>;
function session(principal: Principal): asserts principal is SessionPrincipal {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
}

export function appState(slot: Slot): GitHubRepositoryState {
  const available = configuredApp()?.appId === slot.appId;
  const name = GitHubRepositoryName.safeParse(slot.name).data ?? null;
  return {
    revision: slot.revision,
    canVerify: false,
    name,
    status: !available ? "binding_changed" : slot.accessLost ? "access_lost" : "verified",
    url: available && !slot.accessLost ? githubRepositoryUrl(name, slot.url) : null,
    lossReason: slot.lossReason as GitHubRepositoryState["lossReason"],
    verifiedAt: slot.verifiedAt?.toISOString() ?? null,
  };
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
  const [clock] = await db.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
  if (!login || !clock || login.expiresAt <= clock.now) throw new ApiError("UNAUTHENTICATED");
  return { scope: { workspaceId, projectId }, project };
}

async function locked<T>(
  principal: SessionPrincipal,
  requested: string,
  projectId: string,
  run: (db: Prisma.TransactionClient, scope: Scope, slot: Saved | null, app: App) => Promise<T>,
) {
  return getDb().$transaction(async (db) => {
    const { scope, project } = await lockConnectionProject(db, principal, requested, projectId);
    const app = requireApp();
    if (project.archivedAt) throw conflict("github_archived");
    const slot = await db.projectGitHubRepository.findUnique({
      where: { workspaceId_projectId: scope },
      select,
    });
    if (slot?.revision === 2147483647) throw conflict("github_revision");
    return run(db, scope, slot, app);
  });
}

function limit(principal: SessionPrincipal, operation: string) {
  return limitRequestsPerMinute(`github|${operation}|${principal.userId}`, 10);
}

// Run separately from the project transaction so even a failed start purges old rows.
export async function purgeExpiredFlows() {
  await getDb().$executeRaw`DELETE FROM "GitHubConnectionFlow" WHERE id IN (
    SELECT id FROM "GitHubConnectionFlow" WHERE "expiresAt" <= statement_timestamp()
    ORDER BY "expiresAt" LIMIT 500 FOR UPDATE SKIP LOCKED
  )`;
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
  const now = new Date();
  const project = await db.project.findUnique({
    where: { workspaceId_id: { workspaceId, id: projectId } },
    select: {
      archivedAt: true,
      githubRepository: { select: { revision: true, binding: true } },
      githubFlows: {
        where: {
          userId: principal.userId,
          sessionId: principal.sessionId,
          appId: app.appId,
          session: { userId: principal.userId, expiresAt: { gt: now } },
          expiresAt: { gt: now },
        },
        select: { id: true, revision: true, result: true },
      },
    },
  });
  if (!project) throw new ApiError("NOT_FOUND");
  if (project.archivedAt) throw conflict("github_archived");
  const [flow] = project.githubFlows;
  const slot = project.githubRepository;
  if (!flow || slot?.binding || flow.revision !== (slot?.revision ?? 0))
    return { status: "expired" };
  if (!flow.result) return { status: "pending" };
  return GitHubFlow.parse({ ...Object(flow.result), flowId: flow.id, installUrl: app.installUrl });
}

export async function writeFlow(
  principal: Principal,
  workspace: string,
  project: string,
  input: GitHubFlowWrite,
) {
  session(principal);
  if (input.action === "start") await purgeExpiredFlows();
  await requirePersonalWorkspaceOwner(principal, workspace);
  await limit(principal, input.action);
  if (input.action === "start") {
    return locked(principal, workspace, project, async (db, scope, slot, app) => {
      if (slot?.binding) throw conflict();
      const state = randomBytes(32).toString("base64url");
      const owner = { ...scope, userId: principal.userId };
      await db.gitHubConnectionFlow.deleteMany({
        where: owner,
      });
      await db.gitHubConnectionFlow.create({
        data: {
          ...owner,
          sessionId: principal.sessionId,
          revision: slot?.revision ?? 0,
          appId: app.appId,
          stateHash: hash(state),
          expiresAt: new Date(Date.now() + 600000),
        },
      });
      return { authorizeUrl: authorizeUrl(app, state) };
    });
  }
  const { repositoryId, flowId: id } = input;
  const selection = async (
    db: Prisma.TransactionClient,
    scope: Scope,
    slot: Saved | null,
    app: App,
  ) => {
    const revision = slot?.revision ?? 0;
    if (slot?.binding) throw conflict();
    const flow = await db.gitHubConnectionFlow.findFirst({
      where: {
        ...scope,
        id,
        userId: principal.userId,
        sessionId: principal.sessionId,
        revision,
        appId: app.appId,
        expiresAt: { gt: new Date() },
      },
    });
    const result = GitHubDiscovery.safeParse(flow?.result);
    if (!result.success) throw conflict();
    const candidate = result.data.candidates.find((c) => c.repositoryId === repositoryId);
    if (!candidate) throw conflict();
    return { target: { ...candidate, githubUserId: result.data.githubUserId }, app, revision };
  };
  const before = await locked(principal, workspace, project, selection);
  const verified = await verifyAccess(before.app, before.target);
  if (verified.status === "unavailable") throw new ApiError("SERVICE_UNAVAILABLE");
  if (verified.status === "lost") throw conflict("github_" + verified.reason);
  try {
    return await locked(principal, workspace, project, async (db, scope, slot, app) => {
      const current = await selection(db, scope, slot, app);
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
        name: verified.name,
        url: verified.url,
        verifiedAt: new Date(),
        accessLost: false,
      };
      const saved = await db.projectGitHubRepository.upsert({
        where: { workspaceId_projectId: scope },
        create: { ...scope, ...data },
        update: data,
        select: slotSelect,
      });
      await db.gitHubConnectionFlow.deleteMany({ where: scope });
      return { state: appState(saved) };
    });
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
    where: { ...key, expiresAt: { gt: new Date() } },
    select: { workspaceId: true, projectId: true, id: true, revision: true },
  });
  if (!flow) throw conflict("github_flow_invalid");
  const { workspaceId, projectId, id, revision } = flow;
  const destination = (status: GitHubFlow["status"]) =>
    redirect(`/app/workspaces/${workspaceId}/projects/${projectId}?github=${status}`);
  const save = (result?: Awaited<ReturnType<typeof discover>>) =>
    getDb().$transaction(async (db) => {
      const { scope, project } = await lockConnectionProject(db, principal, workspaceId, projectId);
      if (app.appId !== requireApp().appId) throw conflict();
      const slot = await db.projectGitHubRepository.findUnique({
        where: { workspaceId_projectId: scope },
        select: { binding: true, revision: true },
      });
      const blocked = !!project.archivedAt || !!slot?.binding || revision !== (slot?.revision ?? 0);
      const updated = await db.gitHubConnectionFlow.updateMany({
        where: {
          ...scope,
          ...key,
          id,
          revision,
          expiresAt: { gt: new Date() },
          stateHash: result ? null : key.stateHash,
        },
        data: {
          stateHash: null,
          result: blocked ? { status: "failed", reason: "authorization" } : result,
        },
      });
      if (!updated.count) throw conflict("github_flow_invalid");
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
  return destination((await save(result)) ? result.status : "failed");
}

export async function checkApp(
  principal: Principal,
  workspace: string,
  project: string,
  revision: number,
) {
  session(principal);
  await limit(principal, "check");
  function target(slot: Saved | null, app: App): Target {
    if (
      slot?.revision !== revision ||
      slot.binding !== "app" ||
      slot.connectedBy !== principal.userId ||
      slot.appId !== app.appId
    )
      throw conflict("github_binding_unavailable");
    return {
      installationId: Number(slot.installationId),
      accountId: Number(slot.accountId),
      accountType: slot.accountType as Target["accountType"],
      visibility: slot.visibility as Target["visibility"],
      repositoryId: Number(slot.repositoryId),
      githubUserId: Number(slot.githubUserId),
    };
  }
  const before = await locked(principal, workspace, project, async (_db, _scope, slot, app) => ({
    app,
    target: target(slot, app),
  }));
  const result = await verifyAccess(before.app, before.target);
  if (result.status === "unavailable") throw new ApiError("SERVICE_UNAVAILABLE");
  return locked(principal, workspace, project, async (db, scope, slot, app) => {
    if (JSON.stringify(target(slot, app)) !== JSON.stringify(before.target)) throw conflict();
    const data =
      result.status === "verified"
        ? {
            accessLost: false,
            lossReason: null,
            url: result.url,
            name: result.name,
            githubLogin: result.githubLogin,
            repositoryRole: result.repositoryRole,
            verifiedAt: new Date(),
          }
        : {
            accessLost: true,
            url: null,
            lossReason: result.reason,
            ...("visibility" in result ? { visibility: result.visibility } : {}),
          };
    const saved = await db.projectGitHubRepository.update({
      where: { workspaceId_projectId: scope },
      data: { ...data, revision: revision + 1 },
      select: slotSelect,
    });
    return { state: appState(saved) };
  });
}
