import "server-only";
import type {
  LastActivePreference,
  LeaveTeamInput,
  OnlineTeamMembers,
  PresencePreference,
} from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { requireWorkspaceMember, type Principal } from "./authorization";
import { sharedOnline } from "./shared-activity";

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
      shareLastActive: true,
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

export async function setTeamLastActivePreference(
  principal: Principal,
  requestedWorkspaceId: string,
  { shareLastActive, membershipVersion }: LastActivePreference,
) {
  const { workspaceId, userId } = await getTeamPresencePreference(principal, requestedWorkspaceId);
  const count = await getDb().$executeRaw`
    UPDATE "WorkspaceMember"
    SET "shareLastActive" = ${shareLastActive}
        ${shareLastActive ? Prisma.empty : Prisma.sql`, "lastActiveHour" = NULL`}
    WHERE "workspaceId" = ${workspaceId}::uuid AND "userId" = ${userId}::uuid
      AND "membershipVersion" IS NOT DISTINCT FROM ${membershipVersion}::uuid
  `;
  if (!count) throw new ApiError("CONFLICT");
  return { shareLastActive };
}

export async function recordTeamPresence(
  principal: Principal,
  requestedWorkspaceId: string,
  { membershipVersion }: LeaveTeamInput,
) {
  const db = getDb();
  const current = await getTeamPresencePreference(principal, requestedWorkspaceId);
  if (current.membershipVersion !== membershipVersion) throw new ApiError("CONFLICT");

  // Check membership and each consent again after any concurrent row lock.
  const membership = Prisma.sql`
    "workspaceId" = ${current.workspaceId}::uuid AND "userId" = ${current.userId}::uuid
    AND "membershipVersion" IS NOT DISTINCT FROM ${membershipVersion}::uuid
  `;
  if (current.shareOnlinePresence) {
    await db.$executeRaw`
      UPDATE "WorkspaceMember"
      SET "onlineUntil" = clock_timestamp() + INTERVAL '5 minutes'
      WHERE ${membership} AND "shareOnlinePresence"
    `;
  }
  if (current.shareLastActive) {
    // A repeat signal can renew online presence without writing the hour again.
    const hour = Prisma.sql`date_trunc('hour', statement_timestamp(), 'UTC')`;
    await db.$executeRaw`
      UPDATE "WorkspaceMember"
      SET "lastActiveHour" = ${hour}
      WHERE ${membership} AND "shareLastActive"
        AND ("lastActiveHour" IS NULL OR "lastActiveHour" < ${hour})
    `;
  }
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
          AND ${sharedOnline}
        ORDER BY account.name, member."userId"
      `;
    },
    { isolationLevel: "RepeatableRead" },
  );
}
