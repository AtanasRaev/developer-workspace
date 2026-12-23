import "server-only";
import { createHash, createHmac, randomBytes } from "node:crypto";
import {
  GitHubFlow,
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
import { discover, discovery, verifyAccess, type Target } from "./app-provider";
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

// Keep the same project lock as the pilot. Release all locks before provider calls.
async function locked<T>(
  principal: SessionPrincipal,
  requested: string,
  projectId: string,
  run: (db: Prisma.TransactionClient, scope: Scope, slot: Saved | null, app: App) => Promise<T>,
) {
  return getDb().$transaction(async (db) => {
    const { workspaceId } = await requirePersonalWorkspaceOwner(principal, requested, db);
    const [project] = await db.$queryRaw<{ archivedAt: Date | null }[]>`
      SELECT "archivedAt" FROM "Project" WHERE "workspaceId"=${workspaceId}::uuid AND id=${projectId}::uuid FOR NO KEY UPDATE`;
    if (!project) throw new ApiError("NOT_FOUND");
    const [active] = await db.$queryRaw<{ id: string }[]>`
      SELECT s.id FROM "Session" s JOIN "WorkspaceMember" m ON m."userId"=s."userId"
      JOIN "Workspace" w ON w.id=m."workspaceId"
      WHERE s.id=${principal.sessionId}::uuid AND s."userId"=${principal.userId}::uuid
        AND s."expiresAt">clock_timestamp() AND w.id=${workspaceId}::uuid FOR SHARE`;
    await requirePersonalWorkspaceOwner(principal, workspaceId, db);
    if (!active) throw new ApiError("UNAUTHENTICATED");
    const app = requireApp();
    if (project.archivedAt) throw conflict("github_archived");
    const scope = { workspaceId, projectId };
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

// The signed choice permits an exact session retry after the flow has been deleted.
function receipt(
  app: App,
  principal: SessionPrincipal,
  scope: Scope,
  revision: number,
  id: string,
  repositoryId: number,
) {
  const signature = createHmac("sha256", app.secret)
    .update(
      JSON.stringify([
        "github-choice",
        app.appId,
        principal.userId,
        principal.sessionId,
        scope.workspaceId,
        scope.projectId,
        revision,
        id,
        repositoryId,
      ]),
    )
    .digest("hex");
  return id + "." + signature;
}

export async function readFlow(
  principal: Principal,
  workspace: string,
  project: string,
): Promise<GitHubFlow> {
  session(principal);
  return locked(principal, workspace, project, async (db, scope, slot, app) => {
    const where = { ...scope, userId: principal.userId, sessionId: principal.sessionId };
    await db.gitHubConnectionFlow.deleteMany({
      where: { ...where, expiresAt: { lte: new Date() } },
    });
    const flow = await db.gitHubConnectionFlow.findFirst({
      where: { ...where, appId: app.appId, expiresAt: { gt: new Date() } },
    });
    if (!flow || slot?.binding || flow.revision !== (slot?.revision ?? 0))
      return { status: "expired" };
    if (!flow.result) return { status: "pending" };
    const choice = discovery.safeParse(flow.result);
    if (choice.success)
      return {
        ...choice.data,
        candidates: choice.data.candidates.map((c) => ({
          ...c,
          choice: receipt(app, principal, scope, flow.revision, flow.id, c.repositoryId),
        })),
      };
    return GitHubFlow.parse({ ...Object(flow.result), installUrl: app.installUrl });
  });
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
    return locked(principal, workspace, project, async (db, scope, slot, app) => {
      if (slot?.binding) throw conflict();
      const state = randomBytes(32).toString("base64url");
      const owner = { ...scope, userId: principal.userId };
      await db.gitHubConnectionFlow.deleteMany({
        where: { workspaceId: scope.workspaceId, OR: [owner, { expiresAt: { lte: new Date() } }] },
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
  const { repositoryId, choice } = input;
  const id = choice.slice(0, 36);
  const selection = async (
    db: Prisma.TransactionClient,
    scope: Scope,
    slot: Saved | null,
    app: App,
  ) => {
    const revision = slot?.revision ?? 0;
    if (
      slot?.binding === "app" &&
      slot.connectedBy === principal.userId &&
      slot.appId === app.appId &&
      slot.repositoryId === String(repositoryId) &&
      choice === receipt(app, principal, scope, revision - 1, id, repositoryId)
    )
      return { state: appState(slot) };
    if (slot?.binding || receipt(app, principal, scope, revision, id, repositoryId) !== choice)
      throw conflict();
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
    const result = discovery.safeParse(flow?.result);
    if (!result.success) throw conflict();
    const candidate = result.data.candidates.find((c) => c.repositoryId === repositoryId);
    if (!candidate) throw conflict();
    return { target: { ...candidate, githubUserId: result.data.githubUserId }, app, revision };
  };
  const before = await locked(principal, workspace, project, selection);
  if (before.state) return { state: before.state };
  const verified = await verifyAccess(before.app, before.target);
  if (verified.status === "unavailable") throw new ApiError("SERVICE_UNAVAILABLE");
  if (verified.status === "lost") throw conflict("github_" + verified.reason);
  try {
    return await locked(principal, workspace, project, async (db, scope, slot, app) => {
      const current = await selection(db, scope, slot, app);
      if (current.state) return { state: current.state };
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

function redirect(path: string) {
  return new Response(null, {
    status: 303,
    headers: { location: getAuthEnv().BETTER_AUTH_URL + path, "referrer-policy": "no-referrer" },
  });
}
export function setup() {
  requireApp();
  return redirect("/app");
}

export async function callback(principal: Principal, query: GitHubCallback) {
  session(principal);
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
  const save = (result?: Awaited<ReturnType<typeof discover>>) =>
    locked(principal, workspaceId, projectId, async (db, scope, slot, current) => {
      if (app.appId !== current.appId || slot?.binding || revision !== (slot?.revision ?? 0))
        throw conflict();
      const updated = await db.gitHubConnectionFlow.updateMany({
        where: {
          ...scope,
          ...key,
          id,
          revision,
          expiresAt: { gt: new Date() },
          stateHash: result ? null : key.stateHash,
        },
        data: result ? { result } : { stateHash: null },
      });
      if (!updated.count) throw conflict("github_flow_invalid");
    });
  await save();
  const result =
    query.error || !query.code
      ? ({
          status: "failed",
          reason: query.error === "access_denied" ? "denied" : "authorization",
        } as const)
      : await discover(app, query.state, query.code);
  await save(result);
  return redirect(`/app/workspaces/${workspaceId}/projects/${projectId}?github=${result.status}`);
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
