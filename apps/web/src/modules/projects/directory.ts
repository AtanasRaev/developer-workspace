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
  position: string;
  total: number;
};

export function searchOrder(workspaceId: string, userId: string, input: SearchProjectsInput) {
  const { cursor, archived, sort, text, limit } = input;
  const scope = JSON.stringify(["projects", workspaceId, userId, archived, sort, text, limit]);
  const ascending = sort === "oldest" || sort === "name";
  const direction = ascending ? sql`ASC` : sql`DESC`;
  const comparison = ascending ? sql`>` : sql`<`;
  const name = sort === "name" || sort === "-name";
  const date = sort === "updated" ? "updatedAt" : "createdAt";
  const column = name ? folded : date === "updatedAt" ? sql`p."updatedAt"` : sql`p."createdAt"`;
  const key = cursor
    ? name
      ? readCursor(scope, cursor, "name")
      : readCursor(scope, cursor)
    : null;
  return {
    position: name ? folded : sql`NULL`,
    after: key
      ? sql`AND (${column},p.id) ${comparison} (${"name" in key ? key.name : key.instant}, ${key.id}::uuid)`
      : empty,
    order: sql`${column} ${direction}, p.id ${direction}`,
    count: !cursor,
    encode: (row: Row) =>
      cursorFor(
        scope,
        name ? { name: row.position, id: row.id } : { instant: row[date], id: row.id, flag: false },
      ),
  };
}

export function listOrder(after?: string) {
  return {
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
    (slot.binding IS NOT NULL AND slot.name COLLATE "C" ~ ${REPOSITORY_NAME.source}
      AND strpos(${foldCase(sql`slot.name`)}, ${needle}) > 0))`;
}

export async function directoryPage(
  db: Prisma.TransactionClient,
  workspace: { workspaceId: string; type: string; isOwner: boolean },
  userId: string,
  order: ReturnType<typeof searchOrder>,
  { archived, limit, text }: Pick<SearchProjectsInput, "archived" | "limit" | "text">,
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
    WHERE p."workspaceId" = ${workspaceId}::uuid
      ${archived === "include" ? empty : archived === "only" ? sql`AND p."archivedAt" IS NOT NULL` : sql`AND p."archivedAt" IS NULL`}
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
