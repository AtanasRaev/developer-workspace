import "server-only";
import {
  DEFAULT_PAGE_LIMIT,
  TaskIdParams,
  type CreateTaskInput,
  type ListTasksQuery,
  type TaskItem,
  type UpdateTaskInput,
} from "@devws/contracts";
import { MAX_TASK_REVISION } from "@devws/contracts/task-values";
import type { Prisma } from "@/generated/prisma/client";
import { decodeCursor, encodeCursor } from "@/lib/api/cursor";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { getProjectDetail } from "@/modules/projects";
import { type Principal, requirePersonalWorkspaceOwner } from "@/modules/workspaces/authorization";

type TaskScope = { workspaceId: string; projectId: string };
type TaskKey = TaskScope & { id: string };

const taskListFields = {
  id: true,
  title: true,
  type: true,
  priority: true,
  status: true,
} as const;
const taskDetailFields = {
  ...taskListFields,
  description: true,
  revision: true,
  createdAt: true,
  updatedAt: true,
} as const;
type TaskRow = Prisma.TaskGetPayload<{ select: typeof taskDetailFields }>;

async function requireTaskScope(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
): Promise<TaskScope> {
  if (principal.authMethod === "token") {
    if (principal.purpose !== "TASK_READ") throw new ApiError("FORBIDDEN");
    if (principal.workspaceId !== requestedWorkspaceId.toLowerCase()) {
      throw new ApiError("WORKSPACE_NOT_FOUND");
    }
    if (principal.projectId !== projectId.toLowerCase()) throw new ApiError("NOT_FOUND");
  }
  const { workspaceId } = await requirePersonalWorkspaceOwner(principal, requestedWorkspaceId);
  if (!TaskIdParams.shape.projectId.safeParse(projectId).success) throw new ApiError("NOT_FOUND");
  return { workspaceId, projectId };
}

function taskKey(scope: TaskScope, id: string): TaskKey {
  if (!TaskIdParams.shape.taskId.safeParse(id).success) throw new ApiError("NOT_FOUND");
  return { ...scope, id };
}

function toTaskItem(row: TaskRow): TaskItem {
  return { ...row, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

async function requireTaskReadScope(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
) {
  if (principal.authMethod === "token") {
    await requireTaskScope(principal, requestedWorkspaceId, projectId);
  }
  const { project, workspace } = await getProjectDetail(principal, requestedWorkspaceId, projectId);
  const scope = { workspaceId: workspace.workspaceId, projectId: project.id };
  const where: Prisma.TaskWhereInput =
    workspace.type === "TEAM"
      ? { ...scope, project: { workspace: { members: { some: { userId: principal.userId } } } } }
      : scope;
  return { scope, where, project, workspace };
}

async function lockProject(
  transaction: Prisma.TransactionClient,
  { workspaceId, projectId }: TaskScope,
) {
  // Hold a lock that conflicts with the archive UPDATE until the task write commits.
  const [project] = await transaction.$queryRaw<{ archivedAt: Date | null }[]>`
    SELECT "archivedAt"
    FROM "Project"
    WHERE "workspaceId" = ${workspaceId}::uuid AND "id" = ${projectId}::uuid
    FOR SHARE
  `;
  if (!project) throw new ApiError("NOT_FOUND");
  return project;
}

async function findTask(
  db: Pick<Prisma.TransactionClient, "task">,
  where: Prisma.TaskWhereUniqueInput,
): Promise<TaskRow> {
  const row = await db.task.findUnique({ where, select: taskDetailFields });
  if (!row) throw new ApiError("NOT_FOUND");
  return row;
}

export async function listTasks(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  query: ListTasksQuery,
) {
  const { where, project, workspace } = await requireTaskReadScope(
    principal,
    requestedWorkspaceId,
    projectId,
  );

  const db = getDb();
  const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
  const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
  if (
    after !== undefined &&
    !(await db.task.findFirst({ where: { ...where, id: after }, select: { id: true } }))
  ) {
    throw new ApiError("VALIDATION_ERROR", {
      details: [{ path: ["cursor"], code: "invalid_cursor" }],
    });
  }
  const rows = await db.task.findMany({
    where: { ...where, ...(after === undefined ? {} : { id: { lt: after } }) },
    orderBy: { id: "desc" },
    take: limit + 1,
    select: taskListFields,
  });
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    project,
    workspace,
    items,
    pagination: { nextCursor: last && rows.length > limit ? encodeCursor(last.id) : null },
  };
}

export async function getTask(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  taskId: string,
) {
  const { scope, where, project, workspace } = await requireTaskReadScope(
    principal,
    requestedWorkspaceId,
    projectId,
  );
  const row = await findTask(getDb(), { ...where, ...taskKey(scope, taskId) });
  return { task: toTaskItem(row), project, workspace };
}

export async function createTask(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  input: CreateTaskInput,
): Promise<TaskItem> {
  if (principal.authMethod !== "session") throw new ApiError("FORBIDDEN");
  const scope = await requireTaskScope(principal, requestedWorkspaceId, projectId);
  try {
    return await getDb().$transaction(async (transaction) => {
      const project = await lockProject(transaction, scope);
      if (project.archivedAt !== null) throw new ApiError("CONFLICT");
      const row = await transaction.task.create({
        data: { ...input, ...scope, description: input.description || null },
        select: taskDetailFields,
      });
      return toTaskItem(row);
    });
  } catch (error) {
    if (isUniqueViolation(error, "Task_workspaceId_projectId_creationKey_key")) {
      throw new ApiError("CONFLICT");
    }
    throw error;
  }
}

export async function updateTask(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  taskId: string,
  input: UpdateTaskInput,
): Promise<TaskItem> {
  if (principal.authMethod !== "session") throw new ApiError("FORBIDDEN");
  const scope = await requireTaskScope(principal, requestedWorkspaceId, projectId);
  const key = taskKey(scope, taskId);
  return getDb().$transaction(async (transaction) => {
    const project = await lockProject(transaction, scope);
    const task = await findTask(transaction, key);
    if (project.archivedAt !== null || task.revision !== input.revision) {
      throw new ApiError("CONFLICT");
    }

    const change = {
      title: input.title ?? task.title,
      description: input.description === undefined ? task.description : input.description || null,
      type: input.type ?? task.type,
      priority: input.priority ?? task.priority,
      status: input.status ?? task.status,
    };
    if (
      change.title === task.title &&
      change.description === task.description &&
      change.type === task.type &&
      change.priority === task.priority &&
      change.status === task.status
    ) {
      return toTaskItem(task);
    }
    if (task.revision === MAX_TASK_REVISION) throw new ApiError("CONFLICT");
    const [updated] = await transaction.task.updateManyAndReturn({
      where: { ...key, revision: input.revision },
      data: { ...change, revision: { increment: 1 } },
      select: taskDetailFields,
    });
    if (!updated) throw new ApiError("CONFLICT");
    return toTaskItem(updated);
  });
}
