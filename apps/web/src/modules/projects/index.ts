import "server-only";
import { projectDisplay, projectDisplaySelect } from "@/modules/projects/display";
import {
  DEFAULT_PAGE_LIMIT,
  ProjectIdParams,
  type CreateProjectInput,
  type ListProjectRatesQuery,
  type ListProjectsQuery,
  type Pagination,
  type ProjectDetailItem,
  type ProjectItem,
  type ProjectListItem,
  type ProjectSearch,
  type SearchProjectsInput,
  type ProjectRateItem,
  type SetProjectRateInput,
  type UpdateProjectInput,
} from "@devws/contracts";
import { projectCurrencyMinorUnitDigits } from "@devws/contracts/project-values";
import { Prisma } from "@/generated/prisma/client";
import { decodeCursor, encodeCursor } from "@/lib/api/cursor";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { revokeActiveProjectTokens } from "@/modules/terminal-tokens";
import { lockWorkspaceForTimeWrite, timeWriteTransaction } from "@/modules/time-tracking/locks";
import { type Principal, requireWorkspaceMember } from "@/modules/workspaces/authorization";
import { getWorkspaceSummary } from "@/modules/workspaces/queries";
import { requireTeamOwner, requireWorkspaceOwner } from "@/modules/workspaces/team-owner";
import { directoryPage, listOrder, searchOrder } from "./directory";

type ProjectDb = Pick<Prisma.TransactionClient, "project" | "projectRate">;

const budgetFields = { budgetAmount: true, budgetCurrency: true } as const;
const projectFields = {
  id: true,
  ...projectDisplaySelect,
  archivedAt: true,
  revision: true,
} as const;
type ProjectRow = Prisma.ProjectGetPayload<{ select: typeof projectFields }>;
type ProjectKey = { workspaceId: string; id: string };

type ProjectReadDb = Pick<Prisma.TransactionClient, "project" | "workspace" | "workspaceMember">;

async function requireProjectWorkspace(
  principal: Principal,
  requestedWorkspaceId: string,
  db: ProjectReadDb = getDb(),
) {
  const access = await requireWorkspaceMember(principal, requestedWorkspaceId, db);
  const { workspaceId, role } = access;
  const workspace = await getWorkspaceSummary(access, db);
  const isOwner = role === "OWNER" && workspace.ownerId === principal.userId;
  if (workspace.type === "PERSONAL" && role !== "OWNER") throw new ApiError("FORBIDDEN");
  if (workspace.type === "PERSONAL" && !isOwner) {
    throw new ApiError("WORKSPACE_NOT_FOUND");
  }
  return { workspaceId, type: workspace.type, name: workspace.name, role, isOwner };
}

function teamReadScope(type: "PERSONAL" | "TEAM", userId: string): Prisma.ProjectWhereInput {
  return type === "TEAM" ? { workspace: { members: { some: { userId } } } } : {};
}

function projectKey(workspaceId: string, projectId: string): ProjectKey {
  if (!ProjectIdParams.shape.projectId.safeParse(projectId).success) {
    throw new ApiError("NOT_FOUND");
  }
  return { workspaceId, id: projectId };
}

function toProjectItem(row: ProjectRow): ProjectItem {
  return {
    id: row.id,
    ...projectDisplay(row),
    revision: row.revision,
    archivedAt: row.archivedAt?.toISOString() ?? null,
  };
}

function toProjectReadItem(row: ProjectRow & { createdAt: Date }) {
  return { ...toProjectItem(row), createdAt: row.createdAt.toISOString() };
}

function pageResult<Row extends { id: string }, Item>(
  rows: Row[],
  limit: number,
  toItem: (row: Row) => Item,
): { items: Item[]; pagination: Pagination } {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(toItem),
    pagination: { nextCursor: last && rows.length > limit ? encodeCursor(last.id) : null },
  };
}

function invalidCursor(): ApiError {
  return new ApiError("VALIDATION_ERROR", {
    details: [{ path: ["cursor"], code: "invalid_cursor" }],
  });
}

async function findProject(db: ProjectDb, key: ProjectKey) {
  const project = await db.project.findUnique({
    where: { workspaceId_id: key },
    select: { ...projectFields, clientId: true, ...budgetFields },
  });
  if (!project) throw new ApiError("NOT_FOUND");
  return project;
}

async function readDirectory(
  principal: Principal,
  requestedWorkspaceId: string,
  query: ListProjectsQuery | SearchProjectsInput,
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  return getDb().$transaction(
    async (db) => {
      await db.$executeRaw`SET TRANSACTION READ ONLY`;
      const workspace = await requireProjectWorkspace(principal, requestedWorkspaceId, db);
      const { workspaceId, type } = workspace;
      const { userId, sessionId } = principal;
      const [session] = await db.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Session" WHERE id = ${sessionId}::uuid
      AND "userId" = ${userId}::uuid AND "expiresAt" > transaction_timestamp()`;
      if (!session) throw new ApiError("UNAUTHENTICATED");
      let page: ProjectSearch;
      if ("sort" in query) {
        if (query.filter === "budget" && !workspace.isOwner) throw new ApiError("FORBIDDEN");
        page = await directoryPage(
          db,
          workspace,
          userId,
          searchOrder(workspaceId, userId, query),
          query,
        );
      } else {
        const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
        if (
          after !== undefined &&
          !(await db.project.findFirst({
            where: {
              workspaceId,
              archivedAt: query.archived ? { not: null } : null,
              ...teamReadScope(type, userId),
              id: after,
            },
            select: { id: true },
          }))
        )
          throw invalidCursor();
        page = await directoryPage(db, workspace, userId, listOrder(after), {
          archived: query.archived ? "only" : "exclude",
          limit: query.limit ?? DEFAULT_PAGE_LIMIT,
        });
      }
      await addTaskCounts(db, workspace, userId, page.items);
      return { workspace, page };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

async function addTaskCounts(
  db: Prisma.TransactionClient,
  workspace: Awaited<ReturnType<typeof requireProjectWorkspace>>,
  userId: string,
  items: ProjectListItem[],
) {
  if (items.length) {
    const counts = new Map(items.map((item) => [item.id, item.taskStatusCounts]));
    const groups = await db.task.groupBy({
      by: ["projectId", "status"],
      where: {
        workspaceId: workspace.workspaceId,
        projectId: { in: [...counts.keys()] },
        archivedAt: null,
        project: teamReadScope(workspace.type, userId),
      },
      _count: { _all: true },
    });
    for (const group of groups) {
      const projectCounts = counts.get(group.projectId);
      if (projectCounts) projectCounts[group.status] = group._count._all;
    }
  }
}

export async function listProjects(
  principal: Principal,
  requestedWorkspaceId: string,
  query: ListProjectsQuery,
) {
  const { workspace, page } = await readDirectory(principal, requestedWorkspaceId, query);
  return { items: page.items, pagination: { nextCursor: page.nextCursor }, workspace };
}

export async function searchProjects(
  principal: Principal,
  requestedWorkspaceId: string,
  query: SearchProjectsInput,
) {
  return (await readDirectory(principal, requestedWorkspaceId, query)).page;
}

export async function getProjectDetail(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  db: ProjectReadDb = getDb(),
) {
  const workspace = await requireProjectWorkspace(principal, requestedWorkspaceId, db);
  const ownerScope: Prisma.ProjectWhereInput = {
    workspace: {
      ownerId: principal.userId,
      members: { some: { userId: principal.userId, role: "OWNER" } },
    },
  };
  const row = await db.project.findFirst({
    where: {
      ...projectKey(workspace.workspaceId, projectId),
      ...(workspace.isOwner ? ownerScope : teamReadScope(workspace.type, principal.userId)),
    },
    select: {
      ...projectFields,
      createdAt: true,
      clientId: workspace.isOwner,
      budgetAmount: workspace.isOwner,
      budgetCurrency: workspace.isOwner,
    },
  });
  if (!row) throw new ApiError("NOT_FOUND");
  const project: ProjectDetailItem = toProjectReadItem(row);
  if (workspace.isOwner) {
    project.clientId = row.clientId;
    project.budget =
      row.budgetAmount && row.budgetCurrency
        ? {
            amount: row.budgetAmount.toFixed(projectCurrencyMinorUnitDigits(row.budgetCurrency)),
            currency: row.budgetCurrency,
          }
        : null;
  }
  return { project, workspace };
}

export async function listProjectRates(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  query: ListProjectRatesQuery,
) {
  return getDb().$transaction(
    async (db) => {
      const { workspaceId } = await requireWorkspaceOwner(db, principal, requestedWorkspaceId);
      const project = await findProject(db, projectKey(workspaceId, projectId));
      const scope = { workspaceId, projectId: project.id };
      const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
      const cursor = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
      let before: number | undefined;
      if (cursor !== undefined) {
        const row = await db.projectRate.findFirst({
          where: { ...scope, id: cursor },
          select: { revision: true },
        });
        if (!row) throw invalidCursor();
        before = row.revision;
      }
      const rows = await db.projectRate.findMany({
        where: {
          ...scope,
          revision: { lte: project.revision, ...(before === undefined ? {} : { lt: before }) },
        },
        orderBy: { revision: "desc" },
        take: limit + 1,
        select: { id: true, amount: true, currency: true, effectiveAt: true, revision: true },
      });
      return pageResult(rows, limit, (row): ProjectRateItem => ({
        amount: row.amount.toFixed(4),
        currency: row.currency,
        effectiveAt: row.effectiveAt.toISOString(),
        revision: row.revision,
      }));
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}

export async function createProject(
  principal: Principal,
  requestedWorkspaceId: string,
  { creationKey, name }: CreateProjectInput,
): Promise<ProjectItem> {
  const { workspaceId, type, isOwner } = await requireProjectWorkspace(
    principal,
    requestedWorkspaceId,
  );
  if (!isOwner) throw new ApiError("FORBIDDEN");
  try {
    const data = {
      data: { workspaceId, name, creationKey },
      select: projectFields,
    };
    const db = getDb();
    const row =
      type === "TEAM"
        ? await db.$transaction(async (transaction) => {
            const teamId = await requireTeamOwner(transaction, principal, workspaceId, true);
            return transaction.project.create({
              ...data,
              data: { ...data.data, workspaceId: teamId },
            });
          })
        : await db.project.create(data);
    return toProjectItem(row);
  } catch (error) {
    if (isUniqueViolation(error, "Project_workspaceId_creationKey_key")) {
      throw new ApiError("CONFLICT");
    }
    throw error;
  }
}

async function editableProject(db: ProjectDb, key: ProjectKey, revision: number) {
  const project = await findProject(db, key);
  if (project.archivedAt || project.revision !== revision) throw new ApiError("CONFLICT");
  return project;
}

/** Changes the row only if it is still active and at the revision the caller read. */
async function advanceRevision(
  db: ProjectDb,
  key: ProjectKey,
  revision: number,
  change: Pick<
    Prisma.ProjectUncheckedUpdateManyInput,
    "name" | "color" | "icon" | "archivedAt" | "clientId" | "budgetAmount" | "budgetCurrency"
  > = {},
): Promise<ProjectRow> {
  if (revision === 2147483647) throw new ApiError("CONFLICT");
  const [row] = await db.project.updateManyAndReturn({
    where: { ...key, revision, archivedAt: null },
    data: { ...change, revision: { increment: 1 } },
    select: projectFields,
  });
  if (!row) throw new ApiError("CONFLICT");
  return row;
}

export async function updateProject(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  input: UpdateProjectInput,
): Promise<ProjectItem> {
  const db = getDb();
  return db.$transaction(async (transaction) => {
    const { workspaceId, type } = await requireWorkspaceOwner(
      transaction,
      principal,
      requestedWorkspaceId,
      true,
    );
    const key = projectKey(workspaceId, projectId);
    if ("clientId" in input) {
      const { revision } = input;
      const clientId = input.clientId?.toLowerCase() ?? null;
      const project = await editableProject(transaction, key, revision);
      if (project.clientId === clientId) return toProjectItem(project);
      if (
        clientId !== null &&
        !(await transaction.client.findUnique({
          where: { workspaceId_id: { workspaceId, id: clientId } },
          select: { id: true },
        }))
      ) {
        throw new ApiError("NOT_FOUND");
      }
      return toProjectItem(await advanceRevision(transaction, key, revision, { clientId }));
    }
    if ("budget" in input) {
      const { revision, budget } = input;
      const project = await editableProject(transaction, key, revision);
      const budgetAmount = budget ? new Prisma.Decimal(budget.amount) : null;
      const budgetCurrency = budget?.currency ?? null;
      const sameAmount = budgetAmount
        ? budgetAmount.equals(project.budgetAmount ?? 0)
        : project.budgetAmount === null;
      if (sameAmount && project.budgetCurrency === budgetCurrency) return toProjectItem(project);
      return toProjectItem(
        await advanceRevision(transaction, key, revision, { budgetAmount, budgetCurrency }),
      );
    }
    if (!("archive" in input)) {
      const { revision, name, color, icon } = input;
      const project = await editableProject(transaction, key, revision);
      if (
        (name === undefined || name === project.name) &&
        (color === undefined || color === project.color) &&
        (icon === undefined || icon === project.icon)
      )
        return toProjectItem(project);
      return toProjectItem(
        await advanceRevision(transaction, key, revision, { name, color, icon }),
      );
    }
    if (type === "PERSONAL") await lockWorkspaceForTimeWrite(transaction, workspaceId);
    if (!input.archive) {
      if (input.revision === 2147483647) throw new ApiError("CONFLICT");
      await findProject(transaction, key);
      const [restored] = await transaction.project.updateManyAndReturn({
        where: { ...key, revision: input.revision, archivedAt: { not: null } },
        data: { archivedAt: null, revision: { increment: 1 } },
        select: projectFields,
      });
      if (!restored) throw new ApiError("CONFLICT");
      await revokeActiveProjectTokens(transaction, workspaceId, restored.id);
      return toProjectItem(restored);
    }
    await editableProject(transaction, key, input.revision);
    const timer =
      type === "PERSONAL"
        ? await transaction.projectTimer.findUnique({
            where: { workspaceId, projectId: key.id },
            select: { workspaceId: true },
          })
        : await transaction.teamProjectTimer.findFirst({
            where: { workspaceId, projectId: key.id },
            select: { workspaceId: true },
          });
    if (timer) {
      throw new ApiError("CONFLICT", { details: [{ path: [], code: "timer_unfinished" }] });
    }
    return toProjectItem(
      await advanceRevision(transaction, key, input.revision, { archivedAt: new Date() }),
    );
  }, timeWriteTransaction);
}

export async function setProjectRate(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  { amount, currency, revision }: SetProjectRateInput,
): Promise<ProjectItem> {
  const value = new Prisma.Decimal(amount);
  return getDb().$transaction(async (transaction) => {
    const { workspaceId } = await requireWorkspaceOwner(
      transaction,
      principal,
      requestedWorkspaceId,
      true,
    );
    const key = projectKey(workspaceId, projectId);
    const project = await editableProject(transaction, key, revision);
    // Read the rate as of the validated project revision, even if a concurrent edit commits.
    const current = await transaction.projectRate.findFirst({
      where: { workspaceId, projectId: project.id, revision: { lte: revision } },
      orderBy: { revision: "desc" },
      select: { amount: true, currency: true },
    });
    if (current?.amount.equals(value) && current.currency === currency) {
      return toProjectItem(project);
    }
    const updated = await advanceRevision(transaction, key, revision);
    // Take the effective time after the write has claimed the revision.
    const [timestamp] = await transaction.$queryRaw<{ effectiveAt: Date }[]>`
      SELECT clock_timestamp() AS "effectiveAt"
    `;
    await transaction.projectRate.create({
      data: {
        workspaceId,
        projectId: updated.id,
        revision: updated.revision,
        amount: value,
        currency,
        effectiveAt: timestamp!.effectiveAt,
      },
      select: { id: true },
    });
    return toProjectItem(updated);
  });
}
