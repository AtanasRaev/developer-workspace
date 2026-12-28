import "server-only";
import { cache } from "react";
import type { Pagination, WorkspaceDetail, WorkspaceListItem } from "@devws/contracts";
import type { PrismaClient } from "@/generated/prisma/client";
import { encodeCursor } from "@/lib/api/cursor";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import {
  personalOwnerFilter,
  type Principal,
  type WorkspaceAccess,
} from "@/modules/workspaces/authorization";

export interface WorkspacePage {
  items: WorkspaceListItem[];
  pagination: Pagination;
}

/**
 * Returns one page of the principal's workspaces, oldest first by default. `after` is the
 * last workspace ID of the previous page in the same order.
 * The query uses only the user ID of the principal, so it never returns other users' workspaces.
 */
export async function listWorkspacesForUser(
  principal: Principal,
  page: {
    limit: number;
    after?: string;
    order?: "asc" | "desc";
    roles?: WorkspaceListItem["role"][];
  },
  db: PrismaClient = getDb(),
): Promise<WorkspacePage> {
  const rows = await db.workspaceMember.findMany({
    where: {
      userId: principal.userId,
      role: page.roles ? { in: page.roles } : undefined,
      ...(page.after === undefined
        ? {}
        : { workspaceId: page.order === "desc" ? { lt: page.after } : { gt: page.after } }),
    },
    orderBy: { workspaceId: page.order ?? "asc" },
    take: page.limit + 1,
    select: {
      role: true,
      membershipVersion: true,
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
    ...(row.workspace.type === "TEAM" && row.role === "MEMBER"
      ? { membershipVersion: row.membershipVersion }
      : {}),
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
  db: Pick<PrismaClient, "workspace"> = getDb(),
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

/** Find the signed-in owner's Personal workspace independently of Team pagination. */
export async function personalWorkspaceForMenu(principal: Principal) {
  const membership = await getDb().workspaceMember.findFirst({
    where: { userId: principal.userId, ...personalOwnerFilter(principal.userId) },
    select: {
      workspace: { select: { id: true, name: true, type: true, ownerId: true } },
      role: true,
    },
  });
  return membership ? { ...membership.workspace, role: membership.role } : null;
}

// Use the same projection for the frame, settings and project pages.
const readWorkspace = cache(async (db: Pick<PrismaClient, "workspace">, workspaceId: string) =>
  db.workspace.findUnique({
    where: { id: workspaceId },
    select: { name: true, ownerId: true, type: true },
  }),
);

export async function getWorkspaceSummary(
  access: WorkspaceAccess,
  db: Pick<PrismaClient, "workspace"> = getDb(),
) {
  const workspace = await readWorkspace(db, access.workspaceId);
  if (!workspace) throw new ApiError("WORKSPACE_NOT_FOUND");
  return { ...workspace, id: access.workspaceId, role: access.role };
}
