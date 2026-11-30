import "server-only";
import type { Pagination, WorkspaceDetail, WorkspaceListItem } from "@devws/contracts";
import type { PrismaClient } from "@/generated/prisma/client";
import { encodeCursor } from "@/lib/api/cursor";
import { getDb } from "@/lib/db";
import type { Principal, WorkspaceAccess } from "@/modules/workspaces/authorization";

export interface WorkspacePage {
  items: WorkspaceListItem[];
  pagination: Pagination;
}

/**
 * Returns one page of the workspaces in which the principal is a member, ordered by workspace ID
 * (UUIDv7, creation order). `after` is the last workspace ID of the previous page.
 * The query uses only the user ID of the principal, so it never returns other users' workspaces.
 */
export async function listWorkspacesForUser(
  principal: Principal,
  page: { limit: number; after?: string },
  db: PrismaClient = getDb(),
): Promise<WorkspacePage> {
  const rows = await db.workspaceMember.findMany({
    where: {
      userId: principal.userId,
      ...(page.after === undefined ? {} : { workspaceId: { gt: page.after } }),
    },
    orderBy: { workspaceId: "asc" },
    take: page.limit + 1,
    select: {
      role: true,
      workspace: {
        select: { id: true, name: true, slug: true, type: true, createdAt: true },
      },
    },
  });
  const hasMore = rows.length > page.limit;
  const items = rows.slice(0, page.limit).map((row): WorkspaceListItem => ({
    id: row.workspace.id,
    name: row.workspace.name,
    slug: row.workspace.slug,
    type: row.workspace.type,
    role: row.role,
    createdAt: row.workspace.createdAt.toISOString(),
  }));
  const last = items.at(-1);
  return {
    items,
    pagination: { nextCursor: hasMore && last ? encodeCursor(last.id) : null },
  };
}

/** Returns the details of a workspace. `access` comes from requireWorkspaceMember. */
export async function getWorkspaceDetail(
  access: WorkspaceAccess,
  db: PrismaClient = getDb(),
): Promise<WorkspaceDetail> {
  const workspace = await db.workspace.findUniqueOrThrow({
    where: { id: access.workspaceId },
    select: { id: true, name: true, slug: true, type: true, ownerId: true, createdAt: true },
  });
  return {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    type: workspace.type,
    role: access.role,
    ownerId: workspace.ownerId,
    createdAt: workspace.createdAt.toISOString(),
  };
}
