import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { requireWorkspaceRole, type Principal } from "@/modules/workspaces/authorization";

export async function requireTeamOwner(
  db: Prisma.TransactionClient,
  principal: Principal,
  requestedId: string,
  lock: boolean,
) {
  const { workspaceId, userId } = await requireWorkspaceRole(principal, requestedId, ["OWNER"], db);
  if (!lock) {
    const team = await db.workspace.findFirst({
      where: { id: workspaceId, type: "TEAM", ownerId: userId },
      select: { id: true },
    });
    if (!team) throw new ApiError("WORKSPACE_NOT_FOUND");
    return workspaceId;
  }
  // Serialize Team membership and invitation changes on the Team first, then lock the membership and account.
  const team = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Workspace"
    WHERE id = ${workspaceId}::uuid AND "ownerId" = ${userId}::uuid AND type = 'TEAM'
    FOR NO KEY UPDATE
  `;
  if (!team.length) throw new ApiError("WORKSPACE_NOT_FOUND");
  const owner = await db.$queryRaw<{ userId: string }[]>`
    SELECT "userId" FROM "WorkspaceMember"
    WHERE "workspaceId" = ${workspaceId}::uuid AND "userId" = ${userId}::uuid AND role = 'OWNER'
    FOR SHARE
  `;
  if (!owner.length) throw new ApiError("FORBIDDEN");
  return workspaceId;
}
