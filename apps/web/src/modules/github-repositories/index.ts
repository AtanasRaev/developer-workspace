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
import { limitRequestsPerMinute } from "@/lib/api/rate-limit";
import { getDb } from "@/lib/db";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { requirePersonalWorkspaceOwner, type Principal } from "@/modules/workspaces/authorization";
import { resolveGitHubConnection, slotSelect, type Connection, type Slot } from "./connection";
import { readWithApp, hasPermission, type Permission } from "./app-provider";
import { appState, checkApp, lockConnectionProject, fresh, savedAccess } from "./flow";
import {
  listGitHubBranches,
  listGitHubCommits,
  listGitHubIssues,
  listGitHubPullRequests,
  type VerifiedRepository,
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
  if (context.slot?.binding === "app")
    return appState(context.slot, principal.userId, !!context.project.archivedAt);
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

async function list<
  T extends { status: "listed" | "permission_missing" | "access_lost" | "temporary_failure" },
>(
  principal: Principal,
  workspace: string,
  projectId: string,
  { revision, page }: { revision: number; page: number },
  accessLost: ListingAccessLost,
  permission: Permission,
  read: (reader: Connection | VerifiedRepository, page: number) => Promise<T>,
) {
  const { workspaceId, project, slot } = await readContext(principal, workspace, projectId);
  if (slot?.binding !== "app") {
    const pilot = requireGitHubListingConnection(workspaceId, project, slot, revision, accessLost);
    const result = await read(pilot, page);
    const after = await readContext(principal, workspaceId, projectId);
    const current = requireGitHubListingConnection(
      workspaceId,
      after.project,
      after.slot,
      revision,
      accessLost,
    );
    if (current.fingerprint !== pilot.fingerprint) throw conflict("github_binding_unavailable");
    return result;
  }

  if (revision !== slot.revision) throw conflict("github_revision");
  await limitRequestsPerMinute(`github|list|${principal.userId}`, 30);
  const access = savedAccess(principal, workspaceId, projectId, revision, accessLost);
  let before = await access.snapshot();
  if (!fresh(before.verifiedAt, before.started)) {
    const checked = await access.check(before);
    if (checked.accessLost) throw conflict(accessLost);
    before = await access.snapshot();
  }
  // Token issuance and scope checks can take time. Gate the actual data
  // request and the response independently, after all preceding waits.
  async function current() {
    const now = await access.snapshot();
    if (
      JSON.stringify(before.identity) !== JSON.stringify(now.identity) ||
      !fresh(now.verifiedAt, now.started)
    )
      throw conflict("github_connection_changed");
    return now;
  }
  const result = await readWithApp(before.app, before.identity, permission, async (source) => {
    await current();
    return read(source, page);
  });
  const after = await current();
  if (result.status === "recheck") {
    const checked = await access.check(after);
    if (checked.accessLost) throw conflict(accessLost);
    if (!hasPermission(checked.listPermissions!, permission))
      return { status: "permission_missing" } as const;
    throw new ApiError("SERVICE_UNAVAILABLE");
  }
  return result;
}

export async function readGitHubPullRequests(
  principal: Principal,
  workspaceId: string,
  projectId: string,
  query: GitHubPullRequestQuery,
): Promise<GitHubPullRequestPage> {
  const result = await list(
    principal,
    workspaceId,
    projectId,
    query,
    "github_pr_access_lost",
    "pull_requests",
    listGitHubPullRequests,
  );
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
  const result = await list(
    principal,
    workspaceId,
    projectId,
    query,
    "github_branch_access_lost",
    "contents",
    listGitHubBranches,
  );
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
  const result = await list(
    principal,
    workspaceId,
    projectId,
    query,
    "github_commit_access_lost",
    "contents",
    listGitHubCommits,
  );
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
  const result = await list(
    principal,
    workspaceId,
    projectId,
    query,
    "github_issue_access_lost",
    "issues",
    listGitHubIssues,
  );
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
      const { scope, project, checkExpiry } = await lockConnectionProject(
        transaction,
        principal,
        workspaceId,
        projectId,
      );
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
      await checkExpiry();
      return { state: state(saved, project, pilot) };
    });
  } catch (error) {
    if (isUniqueViolation(error, "ProjectGitHubRepository_workspace_repository_key")) {
      throw conflict("github_repository_already_connected");
    }
    throw error;
  }
}
