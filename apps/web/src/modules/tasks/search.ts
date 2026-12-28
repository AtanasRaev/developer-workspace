import "server-only";
import { projectColumns } from "@/modules/projects/display";
import {
  CompletedTaskAssignees,
  type FlatProjectDisplay,
  type SearchTasksInput,
  type TaskSearch,
} from "@devws/contracts";
import { PullRequestLinkUrl } from "@devws/contracts/manual-link-values";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { cursorFor, foldCase, readCursor } from "@/lib/search";
import { type Principal, requireWorkspaceMember } from "@/modules/workspaces/authorization";
import { getWorkspaceSummary } from "@/modules/workspaces/queries";

const { sql, empty } = Prisma;
type Item = TaskSearch["items"][number];
type Row = FlatProjectDisplay &
  Pick<Item, "id" | "title" | "type" | "status" | "priority" | "revision"> & {
    createdAt: Date;
    updatedAt: Date;
    archivedAt: Date | null;
    completedAssignees: Prisma.JsonValue;
    userId: string | null;
    userName: string | null;
    workspaceId: string;
    workspaceName: string;
    workspaceType: Item["workspace"]["type"];
    projectId: string;
    projectName: string;
    projectArchived: boolean;
    urls: string[];
    rank: number;
  };

function pullRequest(url: string) {
  const parsed = PullRequestLinkUrl.safeParse(url);
  if (!parsed.success || parsed.data !== url) throw new ApiError("INTERNAL_ERROR");
  const digits = url.slice(url.lastIndexOf("/") + 1);
  const number = Number(digits);
  // A manual URL can contain more digits than a safe integer. Links have no saved state.
  return { number: Number.isSafeInteger(number) ? number : digits, state: null, url };
}

function item(row: Row): Item {
  return {
    id: row.id,
    title: row.title,
    type: row.type,
    status: row.status,
    priority: row.priority,
    revision: row.revision,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    archivedAt: row.archivedAt?.toISOString() ?? null,
    project: {
      id: row.projectId,
      name: row.projectName,
      color: row.projectColor,
      icon: row.projectIcon,
      archived: row.projectArchived,
    },
    workspace: { id: row.workspaceId, name: row.workspaceName, type: row.workspaceType },
    assignee:
      row.userId && row.userName !== null ? { userId: row.userId, name: row.userName } : null,
    ...(row.workspaceType === "TEAM" && row.completedAssignees !== null
      ? { completedAssignees: CompletedTaskAssignees.parse(row.completedAssignees) }
      : {}),
    pullRequests: { count: row.urls.length, items: row.urls.slice(0, 3).map(pullRequest) },
  };
}

function assignment(assignee: SearchTasksInput["assignee"], userId: string) {
  if (!assignee) return empty;
  if (assignee === "none") return sql`AND a."userId" IS NULL`;
  if (assignee === "me") return sql`AND (w.type='PERSONAL' OR a."userId"=${userId}::uuid)`;
  return sql`AND w.type='TEAM' AND a."userId"=${assignee}::uuid`;
}

function matches(
  userId: string,
  workspaceId: string | undefined,
  { projectId, archived, assignee, text, type, priority }: SearchTasksInput,
) {
  const active = sql`(t."archivedAt" IS NULL AND p."archivedAt" IS NULL)`;
  return sql`
    FROM "WorkspaceMember" m
    JOIN "Workspace" w ON w.id=m."workspaceId"
    JOIN "Task" t ON t."workspaceId"=m."workspaceId"
    JOIN "Project" p ON p."workspaceId"=t."workspaceId" AND p.id=t."projectId"
    LEFT JOIN "TeamTaskAssignment" a ON a."workspaceId"=t."workspaceId"
      AND a."projectId"=t."projectId" AND a."taskId"=t.id
    WHERE m."userId"=${userId}::uuid
      AND (w.type='TEAM' OR (w."ownerId"=m."userId" AND m.role='OWNER'))
      ${workspaceId ? sql`AND m."workspaceId"=${workspaceId}::uuid` : empty}
      ${projectId ? sql`AND t."projectId"=${projectId}::uuid` : empty}
      ${archived === "include" ? empty : sql`AND ${active}=${archived === "exclude"}`}
      ${assignment(assignee, userId)}
      ${type ? sql`AND t.type = ANY(${type}::"TaskType"[])` : empty}
      ${priority ? sql`AND t.priority = ANY(${priority}::"TaskPriority"[])` : empty}
      ${text ? sql`AND strpos(${foldCase(sql`t.title`)}, ${foldCase(sql`${text}`)}) > 0` : empty}`;
}

export async function searchTasks(
  principal: Principal,
  input: SearchTasksInput,
): Promise<TaskSearch> {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  const { userId, sessionId } = principal;
  const { cursor, ...filters } = input;
  const { sort, limit, status, assignee } = filters;
  const scope = JSON.stringify(["tasks", userId, filters]);
  // All keys descend. Negate the status position to keep the database enum order.
  const rank =
    sort === "priority"
      ? sql`array_position(enum_range(NULL::"TaskPriority"), t.priority)`
      : sort === "status"
        ? sql`-array_position(enum_range(NULL::"TaskStatus"), t.status)`
        : sql`0::int`;
  const instant = sort === "created" ? sql`t."createdAt"` : sql`t."updatedAt"`;

  return getDb().$transaction(
    async (db) => {
      await db.$executeRaw`SET TRANSACTION READ ONLY`;
      const [session] = await db.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Session" WHERE id=${sessionId}::uuid AND "userId"=${userId}::uuid
        AND "expiresAt" > transaction_timestamp()`;
      if (!session) throw new ApiError("UNAUTHENTICATED");
      const access = input.workspaceId
        ? await requireWorkspaceMember(principal, input.workspaceId, db)
        : undefined;
      if (access) {
        const workspace = await getWorkspaceSummary(access, db);
        if (workspace.type === "PERSONAL") {
          if (workspace.ownerId !== userId || access.role !== "OWNER")
            throw new ApiError("WORKSPACE_NOT_FOUND");
          if (assignee && assignee !== "me" && assignee !== "none")
            throw new ApiError("VALIDATION_ERROR");
        }
      }
      const key = cursor ? readCursor(scope, cursor, "rank") : undefined;
      const from = matches(userId, access?.workspaceId, input);
      let countsByStatus: TaskSearch["countsByStatus"];
      if (!key) {
        const groups = await db.$queryRaw<{ status: Item["status"]; count: number }[]>`
        SELECT t.status, count(*)::int AS count ${from} GROUP BY t.status`;
        countsByStatus = { TODO: 0, IN_PROGRESS: 0, DONE: 0 };
        for (const group of groups) countsByStatus[group.status] = group.count;
        if (!groups.length) return { items: [], nextCursor: null, countsByStatus };
      }
      const rows = await db.$queryRaw<Row[]>`
      SELECT t.id, t.title, t.type, t.priority, t.status, t.revision, t."createdAt", t."updatedAt",
        t."archivedAt", t."completedAssignees", t."workspaceId", a."userId",
        (SELECT name FROM "User" WHERE id=a."userId") AS "userName",
        w.name AS "workspaceName", w.type AS "workspaceType", ${rank} AS rank,
        t."projectId", p."archivedAt" IS NOT NULL AS "projectArchived", ${projectColumns(sql`p`)},
        ARRAY(SELECT l.url FROM "TaskPullRequestLink" l
          WHERE l."workspaceId"=t."workspaceId" AND l."projectId"=t."projectId"
            AND l."taskId"=t.id AND l."removedAt" IS NULL
          ORDER BY l."createdAt" DESC, l.id DESC) AS urls
      ${from}
        ${status ? sql`AND t.status = ANY(${status}::"TaskStatus"[])` : empty}
        ${key ? sql`AND (${rank}, ${instant}, t.id) < (${key.rank}, ${key.instant}, ${key.id}::uuid)` : empty}
      ORDER BY rank DESC, ${instant} DESC, t.id DESC LIMIT ${limit + 1}`;
      const last = rows[limit - 1];
      return {
        items: rows.slice(0, limit).map(item),
        countsByStatus,
        nextCursor:
          last && rows.length > limit
            ? cursorFor(scope, {
                instant: sort === "created" ? last.createdAt : last.updatedAt,
                rank: last.rank,
                id: last.id,
              })
            : null,
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
