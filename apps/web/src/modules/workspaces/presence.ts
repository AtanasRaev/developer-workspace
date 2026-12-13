import "server-only";
import type { LeaveTeamInput, OnlineTeamMembers, PresencePreference } from "@devws/contracts";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { requireWorkspaceMember, type Principal } from "./authorization";

export async function getTeamPresencePreference(
  principal: Principal,
  requestedWorkspaceId: string,
  db: Prisma.TransactionClient = getDb(),
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  const { workspaceId, userId } = await requireWorkspaceMember(principal, requestedWorkspaceId, db);
  const preference = await db.workspaceMember.findFirst({
    where: { workspaceId, userId, workspace: { type: "TEAM" } },
    select: {
      membershipVersion: true,
      shareOnlinePresence: true,
      workspace: { select: { name: true } },
    },
  });
  if (!preference) throw new ApiError("WORKSPACE_NOT_FOUND");
  return { workspaceId, userId, ...preference };
}

export async function setTeamPresencePreference(
  principal: Principal,
  requestedWorkspaceId: string,
  { shareOnlinePresence, membershipVersion }: PresencePreference,
) {
  const db = getDb();
  const { workspaceId, userId } = await getTeamPresencePreference(principal, requestedWorkspaceId);
  const count = await db.$executeRaw`
    UPDATE "WorkspaceMember"
    SET "shareOnlinePresence" = ${shareOnlinePresence},
        "onlineUntil" = CASE WHEN ${shareOnlinePresence}
          THEN clock_timestamp() + INTERVAL '5 minutes' ELSE NULL END
    WHERE "workspaceId" = ${workspaceId}::uuid AND "userId" = ${userId}::uuid
      AND "membershipVersion" IS NOT DISTINCT FROM ${membershipVersion}::uuid
  `;
  if (!count) throw new ApiError("CONFLICT");
  return { shareOnlinePresence };
}

export async function recordTeamPresence(
  principal: Principal,
  requestedWorkspaceId: string,
  { membershipVersion }: LeaveTeamInput,
) {
  const db = getDb();
  const current = await getTeamPresencePreference(principal, requestedWorkspaceId);
  if (current.membershipVersion !== membershipVersion) throw new ApiError("CONFLICT");
  if (!current.shareOnlinePresence) return;

  // Check again in the update. A concurrent opt-out or departure must win.
  await db.$executeRaw`
    UPDATE "WorkspaceMember"
    SET "onlineUntil" = clock_timestamp() + INTERVAL '5 minutes'
    WHERE "workspaceId" = ${current.workspaceId}::uuid AND "userId" = ${current.userId}::uuid
      AND "membershipVersion" IS NOT DISTINCT FROM ${membershipVersion}::uuid
      AND "shareOnlinePresence"
  `;
}

export function listOnlineTeamMembers(principal: Principal, requestedWorkspaceId: string) {
  return getDb().$transaction(
    async (db) => {
      const { workspaceId } = await getTeamPresencePreference(principal, requestedWorkspaceId, db);
      return db.$queryRaw<OnlineTeamMembers>`
        SELECT member."userId", account.name
        FROM "WorkspaceMember" member
        JOIN "User" account ON account.id = member."userId"
        WHERE member."workspaceId" = ${workspaceId}::uuid
          AND member."shareOnlinePresence" AND member."onlineUntil" > statement_timestamp()
        ORDER BY account.name, member."userId"
      `;
    },
    { isolationLevel: "RepeatableRead" },
  );
}
