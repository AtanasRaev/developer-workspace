import "server-only";
import type { SharedWorkStatuses, WorkStatusPreference } from "@devws/contracts";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { requireWorkspaceMember, type Principal } from "./authorization";
import { sharedWork } from "./shared-activity";

async function requireTeamMembership(
  db: Prisma.TransactionClient,
  principal: Principal,
  requestedWorkspaceId: string,
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");

  const { workspaceId, userId } = await requireWorkspaceMember(principal, requestedWorkspaceId, db);
  const membership = await db.workspaceMember.findFirst({
    where: { workspaceId, userId, workspace: { type: "TEAM" } },
    select: {
      shareWorkStatus: true,
      shareWorkProject: true,
      membershipVersion: true,
      workspace: { select: { name: true } },
    },
  });
  if (!membership) throw new ApiError("WORKSPACE_NOT_FOUND");
  return { workspaceId, userId, ...membership };
}

export async function getWorkStatusSharing(principal: Principal, requestedWorkspaceId: string) {
  const { workspaceId, workspace, shareWorkStatus, shareWorkProject, membershipVersion } =
    await requireTeamMembership(getDb(), principal, requestedWorkspaceId);
  return {
    workspaceId,
    workspaceName: workspace.name,
    shareWorkStatus,
    shareWorkProject,
    membershipVersion,
  };
}

export async function setWorkStatusSharing(
  principal: Principal,
  requestedWorkspaceId: string,
  { shareWorkStatus, shareWorkProject, membershipVersion }: WorkStatusPreference,
) {
  const db = getDb();
  const { workspaceId, userId } = await requireTeamMembership(db, principal, requestedWorkspaceId);
  const result = await db.workspaceMember.updateMany({
    where: { workspaceId, userId, membershipVersion, workspace: { type: "TEAM" } },
    data: {
      shareWorkStatus,
      // Prisma omits undefined. Keep the saved value in the row, even during concurrent writes.
      shareWorkProject: shareWorkStatus ? shareWorkProject : false,
    },
  });
  if (!result.count) throw new ApiError("CONFLICT");
  return { shareWorkStatus };
}

export function listSharedWorkStatuses(principal: Principal, requestedWorkspaceId: string) {
  return getDb().$transaction(
    async (db) => {
      const { workspaceId } = await requireTeamMembership(db, principal, requestedWorkspaceId);
      return db.$queryRaw<SharedWorkStatuses>`
        SELECT member."userId", account.name, work.state, work.project
        FROM "WorkspaceMember" member
        JOIN "User" account ON account.id = member."userId"
        JOIN LATERAL (${sharedWork}) AS work ON true
        WHERE member."workspaceId" = ${workspaceId}::uuid
        ORDER BY account.name, member."userId"
      `;
    },
    { isolationLevel: "RepeatableRead" },
  );
}
