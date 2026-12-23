import "server-only";
import { createHash } from "node:crypto";
import {
  GitHubRepositoryName,
  githubRepositoryUrl,
  ProjectIdParams,
  type GitHubBranchPage,
  type GitHubBranchQuery,
  type GitHubCommitPage,
  type GitHubCommitQuery,
  type GitHubIssuePage,
  type GitHubIssueQuery,
  type GitHubPullRequestPage,
  type GitHubPullRequestQuery,
  type GitHubRepositoryResult,
  type GitHubRepositoryState,
  type GitHubRepositoryWrite,
} from "@devws/contracts";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { requirePersonalWorkspaceOwner, type Principal } from "@/modules/workspaces/authorization";
import { resolveGitHubConnection, slotSelect, type Connection, type Slot } from "./connection";
import { appState, checkApp } from "./flow";
import {
  listGitHubBranches,
  listGitHubCommits,
  listGitHubIssues,
  listGitHubPullRequests,
  verifyGitHubRepository,
} from "./provider";

type ListingAccessLost =
  | "github_pr_access_lost"
  | "github_branch_access_lost"
  | "github_commit_access_lost"
  | "github_issue_access_lost";

type Scope = { workspaceId: string; projectId: string };
type ProjectState = { archivedAt: Date | null };

const emptySlot = {
  binding: null,
  repositoryId: null,
  name: null,
  url: null,
  verifiedAt: null,
  accessLost: false,
};

const conflict = (code: string) => new ApiError("CONFLICT", { details: [{ path: [], code }] });

async function authorize(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  db: Pick<Prisma.TransactionClient, "workspaceMember" | "workspace">,
): Promise<Scope> {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  const { workspaceId } = await requirePersonalWorkspaceOwner(principal, requestedWorkspaceId, db);
  if (!ProjectIdParams.shape.projectId.safeParse(projectId).success)
    throw new ApiError("NOT_FOUND");
  return { workspaceId, projectId };
}

function slotKey(scope: Scope) {
  return { workspaceId_projectId: scope };
}

function state(
  slot: Slot | null,
  project: ProjectState,
  pilot: Connection | null,
): GitHubRepositoryState {
  if (slot?.binding === "app") return appState(slot);
  const connected = slot?.binding != null;
  const matches = connected && pilot?.fingerprint === slot.binding;
  const status = !connected
    ? "disconnected"
    : !matches
      ? "binding_changed"
      : slot.accessLost
        ? "access_lost"
        : "verified";
  const name = GitHubRepositoryName.safeParse(slot?.name).data ?? null;
  return {
    revision: slot?.revision ?? 0,
    canVerify: project.archivedAt === null && pilot !== null && (!connected || matches),
    status,
    name,
    url: status === "verified" ? githubRepositoryUrl(name, slot?.url ?? null) : null,
    verifiedAt: slot?.verifiedAt?.toISOString() ?? null,
  };
}

async function readContext(principal: Principal, requestedWorkspaceId: string, projectId: string) {
  const db = getDb();
  const scope = await authorize(principal, requestedWorkspaceId, projectId, db);
  const project = await db.project.findUnique({
    where: { workspaceId_id: { workspaceId: scope.workspaceId, id: projectId } },
    select: { archivedAt: true, githubRepository: { select: slotSelect } },
  });
  if (!project) throw new ApiError("NOT_FOUND");
  return { project, slot: project.githubRepository, workspaceId: scope.workspaceId };
}

export async function readGitHubRepository(
  principal: Principal,
  workspaceId: string,
  projectId: string,
): Promise<GitHubRepositoryState> {
  const context = await readContext(principal, workspaceId, projectId);
  return state(
    context.slot,
    context.project,
    resolveGitHubConnection(context.workspaceId, context.slot, { purpose: "verify" }).connection,
  );
}

function checkChange(input: GitHubRepositoryWrite, slot: Slot | null, project: ProjectState) {
  if (input.revision !== (slot?.revision ?? 0) || input.revision === 2147483647) {
    throw conflict("github_revision");
  }
  if (input.action === "disconnect") return;
  if (project.archivedAt !== null) throw conflict("github_archived");
  if (input.action === "check" ? !slot?.binding : slot?.binding != null) {
    throw conflict("github_connection_changed");
  }
}

function requireBinding(pilot: Connection | null): Connection {
  if (!pilot) {
    throw conflict("github_binding_unavailable");
  }
  return pilot;
}

export function requireGitHubPullRequestConnection(
  workspaceId: string,
  project: ProjectState,
  slot: Slot | null,
  revision: number,
): Connection {
  return requireGitHubListingConnection(
    workspaceId,
    project,
    slot,
    revision,
    "github_pr_access_lost",
  );
}

export function requireGitHubListingConnection(
  workspaceId: string,
  project: ProjectState,
  slot: Slot | null,
  revision: number,
  accessLost: ListingAccessLost,
): Connection {
  if (project.archivedAt !== null) throw conflict("github_archived");
  if (!slot?.binding) throw conflict("github_connection_changed");
  if (slot.revision !== revision) throw conflict("github_revision");
  const result = resolveGitHubConnection(workspaceId, slot, { diagnoseMissingKey: true });
  if (result.reason === "access_lost") throw conflict(accessLost);
  return requireBinding(result.connection);
}

async function authorizeListing(
  principal: Principal,
  workspaceId: string,
  projectId: string,
  revision: number,
  accessLost: ListingAccessLost,
) {
  const context = await readContext(principal, workspaceId, projectId);
  return requireGitHubListingConnection(
    context.workspaceId,
    context.project,
    context.slot,
    revision,
    accessLost,
  );
}

export async function readGitHubPullRequests(
  principal: Principal,
  workspaceId: string,
  projectId: string,
  query: GitHubPullRequestQuery,
): Promise<GitHubPullRequestPage> {
  const pilot = await authorizeListing(
    principal,
    workspaceId,
    projectId,
    query.revision,
    "github_pr_access_lost",
  );
  const result = await listGitHubPullRequests(pilot, query.page);
  // Recheck local authorization after the network request. Do not hold database locks during it.
  const current = await authorizeListing(
    principal,
    workspaceId,
    projectId,
    query.revision,
    "github_pr_access_lost",
  );
  if (current.fingerprint !== pilot.fingerprint) throw conflict("github_binding_unavailable");
  switch (result.status) {
    case "listed":
      return { items: result.items, hasNext: result.hasNext };
    case "permission_missing":
      throw conflict("github_pr_permission");
    case "access_lost":
      throw conflict("github_pr_access_lost");
    case "temporary_failure":
      throw new ApiError("SERVICE_UNAVAILABLE");
  }
}

export async function readGitHubBranches(
  principal: Principal,
  workspaceId: string,
  projectId: string,
  query: GitHubBranchQuery,
): Promise<GitHubBranchPage> {
  const authorize = () =>
    authorizeListing(
      principal,
      workspaceId,
      projectId,
      query.revision,
      "github_branch_access_lost",
    );
  const pilot = await authorize();
  const result = await listGitHubBranches(pilot, query.page);
  const current = await authorize();
  if (current.fingerprint !== pilot.fingerprint) throw conflict("github_binding_unavailable");
  switch (result.status) {
    case "listed":
      return { names: result.names, hasNext: result.hasNext, limitReached: result.limitReached };
    case "permission_missing":
      throw conflict("github_branch_permission");
    case "access_lost":
      throw conflict("github_branch_access_lost");
    case "temporary_failure":
      throw new ApiError("SERVICE_UNAVAILABLE");
  }
}

export async function readGitHubCommits(
  principal: Principal,
  workspaceId: string,
  projectId: string,
  query: GitHubCommitQuery,
): Promise<GitHubCommitPage> {
  const authorize = () =>
    authorizeListing(
      principal,
      workspaceId,
      projectId,
      query.revision,
      "github_commit_access_lost",
    );
  const pilot = await authorize();
  const result = await listGitHubCommits(pilot, query.page);
  const current = await authorize();
  if (current.fingerprint !== pilot.fingerprint) throw conflict("github_binding_unavailable");
  switch (result.status) {
    case "listed":
      return { items: result.items, hasNext: result.hasNext, limitReached: result.limitReached };
    case "permission_missing":
      throw conflict("github_commit_permission");
    case "access_lost":
      throw conflict("github_commit_access_lost");
    case "temporary_failure":
      throw new ApiError("SERVICE_UNAVAILABLE");
  }
}

export async function readGitHubIssues(
  principal: Principal,
  workspaceId: string,
  projectId: string,
  query: GitHubIssueQuery,
): Promise<GitHubIssuePage> {
  const authorize = () =>
    authorizeListing(principal, workspaceId, projectId, query.revision, "github_issue_access_lost");
  const pilot = await authorize();
  const result = await listGitHubIssues(pilot, query.page);
  const current = await authorize();
  if (current.fingerprint !== pilot.fingerprint) throw conflict("github_binding_unavailable");
  switch (result.status) {
    case "listed":
      return {
        items: result.items,
        filteredPullRequests: result.filteredPullRequests,
        hasNext: result.hasNext,
        limitReached: result.limitReached,
      };
    case "permission_missing":
      throw conflict("github_issue_permission");
    case "access_lost":
      throw conflict("github_issue_access_lost");
    case "temporary_failure":
      throw new ApiError("SERVICE_UNAVAILABLE");
  }
}

function fingerprint(pilot: Connection, projectId: string, revision: number, name: string) {
  return createHash("sha256")
    .update(JSON.stringify([pilot.fingerprint, projectId, revision, name]))
    .digest("hex");
}

export async function changeGitHubRepository(
  principal: Principal,
  workspaceId: string,
  projectId: string,
  input: GitHubRepositoryWrite,
): Promise<GitHubRepositoryResult> {
  const db = getDb();
  let checkedBinding: string | undefined;
  let verification: Awaited<ReturnType<typeof verifyGitHubRepository>> | undefined;
  if (input.action !== "disconnect") {
    const context = await readContext(principal, workspaceId, projectId);
    checkChange(input, context.slot, context.project);
    if (input.action === "check" && context.slot?.binding === "app")
      return checkApp(principal, workspaceId, projectId, input.revision);
    const config = requireBinding(
      resolveGitHubConnection(context.workspaceId, context.slot, {
        purpose: "verify",
        diagnoseMissingKey: true,
      }).connection,
    );
    checkedBinding = config.fingerprint;
    verification = await verifyGitHubRepository(config);
  }

  try {
    return await db.$transaction(async (transaction) => {
      const scope = await authorize(principal, workspaceId, projectId, transaction);
      // The project lock serializes slot writes and project archival. Do not lock the workspace
      // or call GitHub after taking this lock.
      const [project] = await transaction.$queryRaw<ProjectState[]>`
        SELECT "archivedAt" FROM "Project"
        WHERE "workspaceId" = ${scope.workspaceId}::uuid AND "id" = ${projectId}::uuid
        FOR NO KEY UPDATE
      `;
      if (!project) throw new ApiError("NOT_FOUND");
      await authorize(principal, workspaceId, projectId, transaction);
      const where = slotKey(scope);
      const slot = await transaction.projectGitHubRepository.findUnique({
        where,
        select: slotSelect,
      });
      const pilot = resolveGitHubConnection(
        scope.workspaceId,
        input.action === "disconnect" ? null : slot,
        { purpose: "verify" },
      ).connection;
      checkChange(input, slot, project);

      let data: Pick<Slot, keyof typeof emptySlot> = emptySlot;
      if (input.action !== "disconnect") {
        const config = requireBinding(pilot);
        if (checkedBinding !== config.fingerprint) throw conflict("github_binding_unavailable");
        if (!verification || verification.status === "temporary_failure") {
          throw new ApiError("SERVICE_UNAVAILABLE");
        }
        if (verification.status === "verified") {
          const confirmation = fingerprint(config, projectId, input.revision, verification.name);
          if (input.action === "preview") {
            return {
              state: state(slot, project, pilot),
              preview: { name: verification.name, confirmation },
            };
          }
          if (input.action === "connect" && input.confirmation !== confirmation) {
            throw conflict("github_confirmation_changed");
          }
          data = {
            binding: config.fingerprint,
            repositoryId: String(config.binding.repositoryId),
            name: verification.name,
            url: verification.url,
            verifiedAt: new Date(),
            accessLost: false,
          };
        } else {
          if (input.action !== "check" || !slot) throw conflict("github_access_lost");
          data = {
            binding: slot.binding,
            repositoryId: slot.repositoryId,
            name: slot.name,
            verifiedAt: slot.verifiedAt,
            url: null,
            accessLost: true,
          };
        }
      }

      const next = { ...data, revision: input.revision + 1 };
      const saved = await transaction.projectGitHubRepository.upsert({
        where,
        create: { ...scope, ...next },
        update: next,
        select: slotSelect,
      });
      await transaction.gitHubConnectionFlow.deleteMany({ where: scope });
      return { state: state(saved, project, pilot) };
    });
  } catch (error) {
    if (isUniqueViolation(error, "ProjectGitHubRepository_workspace_repository_key")) {
      throw conflict("github_repository_already_connected");
    }
    throw error;
  }
}
