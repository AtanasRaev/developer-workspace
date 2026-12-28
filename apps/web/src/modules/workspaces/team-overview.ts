import "server-only";
import {
  DEFAULT_PAGE_LIMIT,
  type ListWorkspacesQuery,
  type TeamOverviewItem,
} from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { decodeCursor, encodeCursor } from "@/lib/api/cursor";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import type { Principal } from "./authorization";
import { getTeamPresencePreference } from "./presence";
import { sharedOnline, sharedWork } from "./shared-activity";

export function listTeamOverview(
  principal: Principal,
  requestedWorkspaceId: string,
  query: ListWorkspacesQuery,
) {
  return getDb().$transaction(
    async (db) => {
      const { workspaceId, userId } = await getTeamPresencePreference(
        principal,
        requestedWorkspaceId,
        db,
      );
      const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
      const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
      // Include the cursor row to distinguish an invalid cursor from the end of the list.
      const boundary =
        after === undefined
          ? Prisma.empty
          : Prisma.sql`
        AND (account.name, member."userId") >= (
          SELECT u.name, m."userId" FROM "WorkspaceMember" m
          JOIN "User" u ON u.id = m."userId"
          WHERE m."workspaceId" = ${workspaceId}::uuid AND m."userId" = ${after}::uuid
        )`;
      const rows = await db.$queryRaw<TeamOverviewItem[]>`
        SELECT member."userId", member.name, member.role, member."userId" = ${userId}::uuid AS "isYou",
          CASE WHEN ${sharedOnline} THEN true END AS online,
          work.state AS "workStatus", work.project
        FROM (
          SELECT member."workspaceId", member."userId", account.name, member.role,
            member."shareOnlinePresence", member."onlineUntil", member."shareWorkStatus", member."shareWorkProject"
          FROM "WorkspaceMember" member
          JOIN "User" account ON account.id = member."userId"
          WHERE member."workspaceId" = ${workspaceId}::uuid ${boundary}
          ORDER BY account.name, member."userId"
          LIMIT ${limit + (after === undefined ? 1 : 2)}
        ) member
        LEFT JOIN LATERAL (${sharedWork} LIMIT 1) AS work ON true
        ORDER BY member.name, member."userId"
      `;
      if (after !== undefined && rows.shift()?.userId !== after) {
        throw new ApiError("VALIDATION_ERROR", {
          details: [{ path: ["cursor"], code: "invalid_cursor" }],
        });
      }
      const data = rows.slice(0, limit);
      const last = data.at(-1);
      return {
        data,
        pagination: { nextCursor: last && rows.length > limit ? encodeCursor(last.userId) : null },
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
