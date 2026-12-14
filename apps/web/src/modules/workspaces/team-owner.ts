import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { requireWorkspaceRole, type Principal } from "@/modules/workspaces/authorization";

export async function requireTeamOwner(
  db: Prisma.TransactionClient,
  principal: Pick<Principal, "userId">,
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
  // Use the same Team lock for membership, invitation, and task assignment changes.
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

/** Checks ownership for operations shared by Personal and Team workspaces. */
export async function requireWorkspaceOwner(
  db: Prisma.TransactionClient,
  principal: Pick<Principal, "userId">,
  requestedId: string,
  lockTeam = false,
) {
  const access = await requireWorkspaceRole(principal, requestedId, ["OWNER"], db);
  const workspace = await db.workspace.findFirst({
    where: { id: access.workspaceId, ownerId: access.userId },
    select: { type: true },
  });
  if (!workspace) throw new ApiError("WORKSPACE_NOT_FOUND");
  if (lockTeam && workspace.type === "TEAM") {
    await requireTeamOwner(db, principal, access.workspaceId, true);
  }
  return { ...access, type: workspace.type };
}
