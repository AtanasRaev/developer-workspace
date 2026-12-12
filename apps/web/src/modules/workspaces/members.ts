import "server-only";
import { DEFAULT_PAGE_LIMIT, type ListWorkspacesQuery } from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { decodeCursor, encodeCursor } from "@/lib/api/cursor";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { requireWorkspaceRole, type Principal } from "@/modules/workspaces/authorization";

export async function listTeamMembers(
  principal: Principal,
  requestedWorkspaceId: string,
  query: ListWorkspacesQuery,
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");

  return getDb().$transaction(
    async (db) => {
      const { workspaceId, userId } = await requireWorkspaceRole(
        principal,
        requestedWorkspaceId,
        ["OWNER"],
        db,
      );
      const workspace = await db.workspace.findFirst({
        where: { id: workspaceId, type: "TEAM", ownerId: userId },
        select: { name: true },
      });
      if (!workspace) throw new ApiError("WORKSPACE_NOT_FOUND");

      const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
      const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
      if (
        after !== undefined &&
        !(await db.workspaceMember.findUnique({
          where: { workspaceId_userId: { workspaceId, userId: after } },
          select: { userId: true },
        }))
      ) {
        throw new ApiError("VALIDATION_ERROR", {
          details: [{ path: ["cursor"], code: "invalid_cursor" }],
        });
      }

      const rows = await db.workspaceMember.findMany({
        where: { workspaceId, ...(after === undefined ? {} : { userId: { gt: after } }) },
        orderBy: { userId: "asc" },
        take: limit + 1,
        select: { userId: true, role: true, user: { select: { name: true } } },
      });
      const items = rows
        .slice(0, limit)
        .map(({ userId, role, user }) => ({ userId, name: user.name, role }));
      const last = items.at(-1);
      return {
        workspaceId,
        workspaceName: workspace.name,
        items,
        pagination: { nextCursor: last && rows.length > limit ? encodeCursor(last.userId) : null },
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}
