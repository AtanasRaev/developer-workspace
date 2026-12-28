import "server-only";
import {
  DEFAULT_PAGE_LIMIT,
  CompletedTaskAssignees,
  TaskIdParams,
  type CreateTaskInput,
  type ListTasksQuery,
  type SetTeamTaskAssigneeInput,
  type TaskItem,
  type TaskListItem,
  type UpdateTaskInput,
  type UpdateTeamTaskStatusInput,
} from "@devws/contracts";
import { MAX_TASK_REVISION } from "@devws/contracts/task-values";
import { Prisma } from "@/generated/prisma/client";
import { decodeCursor, encodeCursor } from "@/lib/api/cursor";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { getProjectDetail } from "@/modules/projects";
import { requireActiveTerminalToken } from "@/modules/terminal-tokens";
import {
  type Principal,
  requirePersonalWorkspaceOwner,
  requireWorkspaceMember,
} from "@/modules/workspaces/authorization";
import { requireTeamOwner, requireWorkspaceOwner } from "@/modules/workspaces/team-owner";

type TaskScope = { workspaceId: string; projectId: string };
type TaskKey = TaskScope & { id: string };

const taskListFields = {
  id: true,
  title: true,
  type: true,
  priority: true,
  status: true,
  archivedAt: true,
} as const;
const taskDetailFields = {
  ...taskListFields,
  description: true,
  revision: true,
  createdAt: true,
  updatedAt: true,
} as const;
type TaskRow = Prisma.TaskGetPayload<{ select: typeof taskDetailFields }>;

const assigneeFields = { userId: true, user: { select: { name: true } } } as const;
const assignmentFields = { select: { member: { select: assigneeFields } } } as const;
const teamTaskFields = {
  assignment: assignmentFields,
  completedAssignees: true,
} as const;

function toAssignee({ userId, user }: { userId: string; user: { name: string } }) {
  return { userId, name: user.name };
}

function toTeamTaskFields({
  assignment,
  completedAssignees,
}: Prisma.TaskGetPayload<{ select: typeof teamTaskFields }>) {
  return {
    assignee: assignment ? toAssignee(assignment.member) : null,
    ...(completedAssignees === null
      ? {}
      : { completedAssignees: CompletedTaskAssignees.parse(completedAssignees) }),
  };
}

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

function toTaskListItem(
  row: Prisma.TaskGetPayload<{ select: typeof taskListFields }>,
): TaskListItem {
  return { ...row, archivedAt: row.archivedAt?.toISOString() ?? null };
}

function toTaskItem({ description, revision, createdAt, updatedAt, ...task }: TaskRow): TaskItem {
  return {
    ...toTaskListItem(task),
    description,
    revision,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
  };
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
  const pageQuery = {
    where: { ...where, ...(after === undefined ? {} : { id: { lt: after } }) },
    orderBy: { id: "desc" as const },
    take: limit + 1,
  };
  let rows: TaskListItem[];
  if (workspace.type === "TEAM") {
    const [tasks] = await db.$transaction(
      [
        db.task.findMany({
          ...pageQuery,
          select: { ...taskListFields, ...teamTaskFields },
        }),
      ],
      { isolationLevel: "RepeatableRead" },
    );
    rows = tasks.map(({ assignment, completedAssignees, ...task }) => ({
      ...toTaskListItem(task),
      ...toTeamTaskFields({ assignment, completedAssignees }),
    }));
  } else {
    rows = (await db.task.findMany({ ...pageQuery, select: taskListFields })).map(toTaskListItem);
    if (principal.authMethod === "token") await requireActiveTerminalToken(db, principal);
  }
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
  const db = getDb();
  const key = { ...where, ...taskKey(scope, taskId) };
  if (workspace.type === "PERSONAL") {
    const task = toTaskItem(await findTask(db, key));
    if (principal.authMethod === "token") await requireActiveTerminalToken(db, principal);
    return { task, project, workspace };
  }
  // Read the task and its membership from the same snapshot during a concurrent removal.
  const [row] = await db.$transaction(
    [
      db.task.findUnique({
        where: key,
        select: { ...taskDetailFields, ...teamTaskFields },
      }),
    ],
    { isolationLevel: "RepeatableRead" },
  );
  if (!row) throw new ApiError("NOT_FOUND");
  const { assignment, completedAssignees, ...fields } = row;
  const task: TaskItem = {
    ...toTaskItem(fields),
    ...toTeamTaskFields({ assignment, completedAssignees }),
  };
  return { task, project, workspace };
}

export async function listTeamTaskAssignees(principal: Principal, requestedWorkspaceId: string) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  const db = getDb();
  const workspaceId = await requireTeamOwner(db, principal, requestedWorkspaceId, false);
  const members = await db.workspaceMember.findMany({
    where: { workspaceId },
    select: assigneeFields,
    orderBy: [{ user: { name: "asc" } }, { userId: "asc" }],
  });
  return members.map(toAssignee);
}

async function lockTaskAccess(
  db: Prisma.TransactionClient,
  principal: Principal,
  requestedWorkspaceId: string,
  operation: "create" | "assign" | "status",
) {
  const { workspaceId, userId } = await requireWorkspaceMember(principal, requestedWorkspaceId, db);
  // Serialize assignment decisions even when the task has no assignment row to lock.
  const lock = operation === "assign" ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.sql`FOR SHARE`;
  const [team] = await db.$queryRaw<{ ownerId: string }[]>`
    SELECT "ownerId" FROM "Workspace"
    WHERE id = ${workspaceId}::uuid AND type = 'TEAM'
    ${lock}
  `;
  if (!team) {
    if (operation !== "create") throw new ApiError("WORKSPACE_NOT_FOUND");
    const owner = await requirePersonalWorkspaceOwner(principal, workspaceId, db);
    return { ...owner, isOwner: true, isTeam: false };
  }

  // Removal and ownership transfer can commit while this transaction waits for the Team.
  const access = await requireWorkspaceMember(principal, workspaceId, db);
  const isOwner = access.role === "OWNER" && team.ownerId === userId;
  // Status changes also need the assignment, so check that permission after the task lookup.
  if (operation !== "status" && !isOwner && access.role !== "MEMBER") {
    throw new ApiError("FORBIDDEN");
  }
  return { ...access, isOwner, isTeam: true };
}

export async function setTeamTaskAssignee(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  taskId: string,
  { userId }: SetTeamTaskAssigneeInput,
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  return getDb().$transaction(async (db) => {
    const {
      workspaceId,
      userId: callerId,
      isOwner,
    } = await lockTaskAccess(db, principal, requestedWorkspaceId, "assign");
    // Reject other IDs before any lookup of the requested user.
    if (!isOwner && userId !== null && userId.toLowerCase() !== callerId) {
      throw new ApiError("FORBIDDEN");
    }
    if (!TaskIdParams.shape.projectId.safeParse(projectId).success) throw new ApiError("NOT_FOUND");
    const key = taskKey({ workspaceId, projectId }, taskId);
    const project = await lockProject(db, key);
    const task = await db.task.findUnique({
      where: key,
      select: { archivedAt: true, assignment: assignmentFields },
    });
    if (!task) throw new ApiError("NOT_FOUND");
    if (project.archivedAt !== null || task.archivedAt !== null) throw new ApiError("CONFLICT");

    const scope = { workspaceId, projectId, taskId };
    const current = task.assignment?.member;
    if (!isOwner && current && current.userId !== callerId) {
      throw new ApiError(userId === null ? "FORBIDDEN" : "CONFLICT");
    }
    if (userId === null) {
      if (current)
        await db.teamTaskAssignment.delete({ where: { workspaceId_projectId_taskId: scope } });
      return { assignee: null };
    }
    if (current?.userId === userId.toLowerCase()) return { assignee: toAssignee(current) };
    const member = await db.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId } },
      select: assigneeFields,
    });
    if (!member) throw new ApiError("CONFLICT");

    if (current) {
      await db.teamTaskAssignment.update({
        where: { workspaceId_projectId_taskId: scope },
        data: { userId: member.userId },
      });
    } else {
      await db.teamTaskAssignment.create({ data: { ...scope, userId: member.userId } });
    }
    return { assignee: toAssignee(member) };
  });
}

export async function updateTeamTaskStatus(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  taskId: string,
  input: UpdateTeamTaskStatusInput,
): Promise<TaskItem> {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  return getDb().$transaction(async (db) => {
    const { workspaceId, userId, role, isOwner } = await lockTaskAccess(
      db,
      principal,
      requestedWorkspaceId,
      "status",
    );
    if (!TaskIdParams.shape.projectId.safeParse(projectId).success) throw new ApiError("NOT_FOUND");
    const key = taskKey({ workspaceId, projectId }, taskId);
    const project = await lockProject(db, key);
    const row = await db.task.findUnique({
      where: key,
      select: { ...taskDetailFields, ...teamTaskFields },
    });
    if (!row) throw new ApiError("NOT_FOUND");
    const { assignment, completedAssignees, ...task } = row;
    const assignments = toTeamTaskFields({ assignment, completedAssignees });
    const isAssignedMember = role === "MEMBER" && assignments.assignee?.userId === userId;
    if (!isOwner && !isAssignedMember) {
      throw new ApiError("FORBIDDEN");
    }
    if (
      project.archivedAt !== null ||
      task.archivedAt !== null ||
      task.revision !== input.revision
    ) {
      throw new ApiError("CONFLICT");
    }
    if (task.status === input.status) return { ...toTaskItem(task), ...assignments };

    const updated = await saveTaskChange(db, key, task, { status: input.status });
    return { ...toTaskItem(updated), ...assignments };
  });
}

async function saveTaskChange(
  db: Prisma.TransactionClient,
  key: TaskKey,
  task: TaskRow,
  change: Partial<
    Pick<TaskRow, "title" | "description" | "type" | "priority" | "status" | "archivedAt">
  >,
) {
  if (task.revision === MAX_TASK_REVISION) throw new ApiError("CONFLICT");
  const [updated] = await db.task.updateManyAndReturn({
    where: { ...key, revision: task.revision },
    data: { ...change, revision: { increment: 1 } },
    select: taskDetailFields,
  });
  if (!updated) throw new ApiError("CONFLICT");
  return updated;
}

export async function createTask(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
  input: CreateTaskInput,
): Promise<TaskItem> {
  if (principal.authMethod !== "session") throw new ApiError("FORBIDDEN");
  try {
    return await getDb().$transaction(async (transaction) => {
      const { workspaceId, isTeam } = await lockTaskAccess(
        transaction,
        principal,
        requestedWorkspaceId,
        "create",
      );
      if (!TaskIdParams.shape.projectId.safeParse(projectId).success)
        throw new ApiError("NOT_FOUND");
      const scope = { workspaceId, projectId };
      const project = await lockProject(transaction, scope);
      if (project.archivedAt !== null) throw new ApiError("CONFLICT");
      const row = await transaction.task.create({
        data: { ...input, ...scope, description: input.description || null },
        select: taskDetailFields,
      });
      return {
        ...toTaskItem(row),
        ...(isTeam ? { assignee: null } : {}),
      };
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
  return getDb().$transaction(async (transaction) => {
    const { workspaceId, type } = await requireWorkspaceOwner(
      transaction,
      principal,
      requestedWorkspaceId,
      true,
    );
    if (!TaskIdParams.shape.projectId.safeParse(projectId).success) throw new ApiError("NOT_FOUND");
    const scope = { workspaceId, projectId };
    const key = taskKey(scope, taskId);
    const project = await lockProject(transaction, scope);
    const row = await transaction.task.findUnique({
      where: key,
      select: { ...taskDetailFields, ...teamTaskFields },
    });
    if (!row) throw new ApiError("NOT_FOUND");
    const { assignment, completedAssignees, ...task } = row;
    if (project.archivedAt !== null || task.revision !== input.revision) {
      throw new ApiError("CONFLICT");
    }
    const assignments = type === "TEAM" ? toTeamTaskFields({ assignment, completedAssignees }) : {};
    if (input.archive !== undefined) {
      if (input.archive === (task.archivedAt !== null)) throw new ApiError("CONFLICT");
      const changed = input.archive ? new Date() : null;
      const updated = await saveTaskChange(transaction, key, task, { archivedAt: changed });
      return { ...toTaskItem(updated), ...assignments };
    }
    if (task.archivedAt !== null) throw new ApiError("CONFLICT");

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
      return { ...toTaskItem(task), ...assignments };
    }
    return { ...toTaskItem(await saveTaskChange(transaction, key, task, change)), ...assignments };
  });
}
