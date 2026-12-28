import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { requireWorkspaceMember, type Principal } from "@/modules/workspaces/authorization";

type WorkReader = {
  workspaceId: string;
  userId: string;
  owner: boolean;
  now: Date;
  zone: string | null;
};

export async function workRead<T>(
  principal: Principal,
  requestedId: string,
  read: (db: Prisma.TransactionClient, reader: WorkReader) => Promise<T>,
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  return getDb().$transaction(
    async (db) => {
      await db.$executeRaw`SET TRANSACTION READ ONLY`;
      const { workspaceId, userId, role } = await requireWorkspaceMember(
        principal,
        requestedId,
        db,
      );
      const [context] = await db.$queryRaw<
        [{ team: boolean; owned: boolean; zone: string | null; now: Date; live: boolean }]
      >`
      SELECT w.type = 'TEAM' AS team, w."ownerId" = ${userId}::uuid AS owned,
        u.timezone AS zone, transaction_timestamp() AS now,
        EXISTS(SELECT FROM "Session" WHERE id = ${principal.sessionId}::uuid
          AND "userId" = ${userId}::uuid AND "expiresAt" > statement_timestamp()) AS live
      FROM "Workspace" w LEFT JOIN "UserPreferences" u ON u."userId" = ${userId}::uuid
      WHERE w.id = ${workspaceId}::uuid`;
      if (!context.live) throw new ApiError("UNAUTHENTICATED");
      const owner = context.owned && role === "OWNER";
      if (!context.team && !owner)
        throw new ApiError(role === "OWNER" ? "WORKSPACE_NOT_FOUND" : "FORBIDDEN");
      return read(db, { workspaceId, userId, owner, now: context.now, zone: context.zone });
    },
    { isolationLevel: "RepeatableRead" },
  );
}

const { sql, empty } = Prisma;

export function workEntryScope(workspaceId: string, member: string | null, projectId?: string) {
  return sql`e."workspaceId" = ${workspaceId}::uuid
    ${projectId ? sql`AND e."projectId" = ${projectId}::uuid` : empty}
    ${member ? sql`AND e."timerUserId" = ${member}::uuid` : empty}`;
}

// A linked entry also needs a start receipt for the same recorder.
export function visibleSessions(workspaceId: string, member: string | null, filters = empty) {
  return sql`e."completedSessionId" IN (
    SELECT s.id FROM "CompletedTimerSession" s
    ${
      member
        ? sql`JOIN "ProjectTimerRequest" r ON r."workspaceId" = s."workspaceId"
      AND r."requestKey" = s."startRequestKey" AND r."timerUserId" = ${member}::uuid`
        : empty
    }
    WHERE s."workspaceId" = ${workspaceId}::uuid ${filters}
  )`;
}
