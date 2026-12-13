import "server-only";
import type { WorkStatusPreference } from "@devws/contracts";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { requireWorkspaceMember, type Principal } from "./authorization";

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
      membershipVersion: true,
      workspace: { select: { name: true } },
    },
  });
  if (!membership) throw new ApiError("WORKSPACE_NOT_FOUND");
  return { workspaceId, userId, ...membership };
}

export async function getWorkStatusSharing(principal: Principal, requestedWorkspaceId: string) {
  const { workspaceId, workspace, shareWorkStatus, membershipVersion } =
    await requireTeamMembership(getDb(), principal, requestedWorkspaceId);
  return { workspaceId, workspaceName: workspace.name, shareWorkStatus, membershipVersion };
}

export async function setWorkStatusSharing(
  principal: Principal,
  requestedWorkspaceId: string,
  { shareWorkStatus, membershipVersion }: WorkStatusPreference,
) {
  const db = getDb();
  const { workspaceId, userId } = await requireTeamMembership(db, principal, requestedWorkspaceId);
  const result = await db.workspaceMember.updateMany({
    where: { workspaceId, userId, membershipVersion, workspace: { type: "TEAM" } },
    data: { shareWorkStatus },
  });
  if (!result.count) throw new ApiError("CONFLICT");
  return { shareWorkStatus };
}
