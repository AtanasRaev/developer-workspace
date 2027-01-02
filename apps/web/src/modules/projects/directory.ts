import "server-only";
import type { ProjectListItem, SearchProjectsInput } from "@devws/contracts";
import { REPOSITORY_NAME } from "@devws/contracts/github-repository-values";
import { Prisma } from "@/generated/prisma/client";
import { encodeCursor } from "@/lib/api/cursor";
import { cursorFor, foldCase, readCursor } from "@/lib/search";
import { repositoryState } from "@/modules/github-repositories";
import { savedColumns, savedJoins, type Saved } from "@/modules/github-repositories/read-context";
import { projectColumns, projectDisplay } from "./display";

const { sql, empty } = Prisma;
const folded = foldCase(sql`p.name`);

type Row = Saved & {
  id: string;
  projectName: string;
  projectColor: string | null;
  projectIcon: string | null;
  projectRevision: number;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  connectorOwner: boolean;
  started: Date;
  position: string | null;
  total: number;
};

export function searchOrder(workspaceId: string, userId: string, input: SearchProjectsInput) {
  const { cursor, archived, sort, text, limit, filter } = input;
  const parts = ["projects", workspaceId, userId, archived, sort, text, limit];
  if (filter) parts.push(filter);
  const scope = JSON.stringify(parts);
  const ascending = ["oldest", "name", "repository", "completion"].includes(sort);
  const direction = ascending ? sql`ASC` : sql`DESC`;
  const comparison = ascending ? sql`>` : sql`<`;
  const date = sort === "updated" ? "updatedAt" : "createdAt";
  const repository = sort === "repository" || sort === "-repository";
  const completion = sort === "completion" || sort === "-completion";
  const byValue = repository || completion || sort === "name" || sort === "-name";
  const column = byValue
    ? sql`sort_key.value`
    : date === "updatedAt"
      ? sql`p."updatedAt"`
      : sql`p."createdAt"`;
  const key = cursor
    ? byValue
      ? readCursor(scope, cursor, "name")
      : readCursor(scope, cursor)
    : null;
  // Empty positions identify the last group. No visible repository or share is an empty string.
  const nullable = repository || completion;
  const after =
    key && nullable && "name" in key && key.name === ""
      ? sql`AND ${column} IS NULL AND p.id ${comparison} ${key.id}::uuid`
      : key
        ? sql`AND ((${column},p.id) ${comparison} (${"name" in key ? key.name : key.instant}, ${key.id}::uuid)
        ${nullable ? sql`OR ${column} IS NULL` : empty})`
        : empty;
  const value = repository
    ? sql`CASE WHEN ${visibleRepository} THEN ${foldCase(sql`slot.name`)} END`
    : completion
      ? completionShare
      : folded;
  return {
    join: byValue ? sql`CROSS JOIN LATERAL (SELECT ${value} AS value) sort_key` : empty,
    position: byValue ? column : sql`NULL`,
    after,
    order: sql`${column} ${direction} NULLS LAST, p.id ${direction}`,
    count: !cursor,
    encode: (row: Row) =>
      cursorFor(
        scope,
        byValue
          ? { name: row.position ?? "", id: row.id }
          : { instant: row[date], id: row.id, flag: false },
      ),
  };
}

const visibleRepository = sql`slot.binding IS NOT NULL AND slot.name COLLATE "C" ~ ${REPOSITORY_NAME.source}`;
const activeTasks = sql`FROM "Task" t WHERE t."workspaceId"=p."workspaceId" AND t."projectId"=p.id AND t."archivedAt" IS NULL`;
// All shares have the same scale and one digit before the decimal point. Text order preserves
// the numeric order and keeps the full position in the cursor, including ties.
const completionShare = sql`(SELECT ((count(*) FILTER (WHERE t.status='DONE'))::numeric(60,40)
  / nullif(count(*),0))::numeric(60,40)::text COLLATE "C" ${activeTasks})`;

function projectFilter(filter: SearchProjectsInput["filter"]) {
  switch (filter) {
    case "repository":
      return sql`AND slot.binding IS NOT NULL`;
    case "no-repository":
      return sql`AND slot.binding IS NULL`;
    case "open-tasks":
      return sql`AND EXISTS (SELECT 1 ${activeTasks} AND t.status <> 'DONE')`;
    case "budget":
      return sql`AND p."budgetAmount" IS NOT NULL`;
    default:
      return empty;
  }
}

export function listOrder(after?: string) {
  return {
    join: empty,
    position: sql`NULL`,
    after: after ? sql`AND p.id < ${after}::uuid` : empty,
    order: sql`p.id DESC`,
    count: false,
    encode: (row: Row) => encodeCursor(row.id),
  };
}

function textFilter(text?: string) {
  if (!text) return empty;
  const needle = foldCase(sql`${text}`);
  // Apply the project page's name validator before counting or paging matches.
  return sql`AND (strpos(${folded}, ${needle}) > 0 OR
    (${visibleRepository}
      AND strpos(${foldCase(sql`slot.name`)}, ${needle}) > 0))`;
}

export async function directoryPage(
  db: Prisma.TransactionClient,
  workspace: { workspaceId: string; type: string; isOwner: boolean },
  userId: string,
  order: ReturnType<typeof searchOrder>,
  {
    archived,
    limit,
    text,
    filter,
  }: Pick<SearchProjectsInput, "archived" | "limit" | "text" | "filter">,
) {
  const { workspaceId } = workspace;
  const sent = performance.now();
  const rows = await db.$queryRaw<Row[]>`
    SELECT p.id, ${projectColumns(sql`p`)}, p.revision AS "projectRevision",
      p."archivedAt", p."createdAt", p."updatedAt", ${order.position} AS position,
      ${order.count ? sql`count(*) OVER ()::int` : sql`NULL`} AS total,
      statement_timestamp() AS started, connector."userId" IS NOT NULL AS "connectorOwner",
      ${savedColumns}
    FROM "Project" p
    JOIN "Workspace" w ON w.id = p."workspaceId"
    JOIN "WorkspaceMember" m ON m."workspaceId" = w.id AND m."userId" = ${userId}::uuid
    ${savedJoins}
    ${order.join}
    WHERE p."workspaceId" = ${workspaceId}::uuid
      ${archived === "include" ? empty : archived === "only" ? sql`AND p."archivedAt" IS NOT NULL` : sql`AND p."archivedAt" IS NULL`}
      ${projectFilter(filter)}
      ${textFilter(text)}
      ${order.after}
    ORDER BY ${order.order}
    LIMIT ${limit + 1}`;
  const page = rows.slice(0, limit);
  const items = page.map((row): ProjectListItem => {
    const saved = row.binding
      ? repositoryState(userId, {
          workspaceId,
          team: workspace.type === "TEAM",
          owner: workspace.isOwner,
          connectorOwner: row.connectorOwner,
          project: row,
          slot: row,
          sent,
          started: row.started,
        })
      : null;
    return {
      id: row.id,
      ...projectDisplay({ name: row.projectName, color: row.projectColor, icon: row.projectIcon }),
      revision: row.projectRevision,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      archivedAt: row.archivedAt?.toISOString() ?? null,
      repository: saved
        ? {
            name: saved.name,
            status: saved.status === "verified" ? "connected" : "needs_attention",
          }
        : null,
      taskStatusCounts: { TODO: 0, IN_PROGRESS: 0, DONE: 0 },
    };
  });
  const last = page.at(-1);
  return {
    items,
    nextCursor: last && rows.length > limit ? order.encode(last) : null,
    ...(order.count ? { total: rows[0]?.total ?? 0 } : {}),
  };
}
