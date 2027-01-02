import "server-only";
import type { WorkspaceRole } from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import {
  requireWorkspaceMember,
  type Principal,
  type SessionPrincipal,
} from "@/modules/workspaces/authorization";

const { sql, empty } = Prisma;

type Membership = {
  id: string;
  role: WorkspaceRole;
  team: boolean;
  owner: boolean;
  version: string;
};
type WorkContext = {
  now: Date;
  zone: string | null;
  memberships: Membership[];
};
export type WorkScope = { principal: SessionPrincipal; workspaceId?: string };

// Use the same live membership test for the cursor and in the data statement.
export function workAccess({ principal, workspaceId }: WorkScope) {
  return sql`caller AS (
    SELECT "userId" FROM "Session" WHERE id = ${principal.sessionId}::uuid
      AND "userId" = ${principal.userId}::uuid AND "expiresAt" > statement_timestamp()
  ), memberships AS (
    SELECT w.id, w.name, m.role, w.type='TEAM' AS team,
      w."ownerId"=m."userId" AND m.role='OWNER' AS owner,
      coalesce(m."membershipVersion"::text, extract(epoch FROM m."createdAt")::text) AS version
    FROM caller JOIN "WorkspaceMember" m USING ("userId")
    JOIN "Workspace" w ON w.id=m."workspaceId"
    ${workspaceId ? sql`WHERE m."workspaceId"=${workspaceId}::uuid` : empty}
  )`;
}

export async function workSnapshot<T>(
  principal: Principal,
  requestedId: string | undefined,
  read: (db: Prisma.TransactionClient, scope: WorkScope, context: WorkContext) => Promise<T>,
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  return getDb().$transaction(
    async (db) => {
      await db.$executeRaw`SET TRANSACTION READ ONLY`;
      const access =
        requestedId === undefined
          ? undefined
          : await requireWorkspaceMember(principal, requestedId, db);
      const scope = { principal, workspaceId: access?.workspaceId };
      const [context] = await db.$queryRaw<WorkContext[]>`
        WITH ${workAccess(scope)}
        SELECT u.timezone AS zone, transaction_timestamp() AS now,
          coalesce((SELECT json_agg(a ORDER BY id) FROM
            (SELECT id, role, team, owner, version FROM memberships) a), '[]') AS memberships
        FROM caller LEFT JOIN "UserPreferences" u USING ("userId")`;
      if (!context) throw new ApiError("UNAUTHENTICATED");
      if (access) {
        const selected = context.memberships[0];
        if (!selected) throw new ApiError("WORKSPACE_NOT_FOUND");
        if (!selected.team && !selected.owner)
          throw new ApiError(access.role === "OWNER" ? "WORKSPACE_NOT_FOUND" : "FORBIDDEN");
      }
      return read(db, scope, context);
    },
    { isolationLevel: "RepeatableRead" },
  );
}

export function workRead<T>(
  principal: Principal,
  requestedId: string,
  read: (
    db: Prisma.TransactionClient,
    reader: {
      workspaceId: string;
      userId: string;
      owner: boolean;
      now: Date;
      zone: string | null;
    },
  ) => Promise<T>,
) {
  return workSnapshot(principal, requestedId, (db, _, { memberships, now, zone }) => {
    const { id, owner } = memberships[0]!;
    return read(db, { workspaceId: id, userId: principal.userId, owner, now, zone });
  });
}

export function workEntryScope(workspaceId: string, member: string | null, projectId?: string) {
  return sql`e."workspaceId" = ${workspaceId}::uuid
    ${projectId ? sql`AND e."projectId" = ${projectId}::uuid` : empty}
    ${member ? sql`AND e."timerUserId" = ${member}::uuid` : empty}`;
}

// A linked entry also needs a start receipt for the same recorder.
export function visibleSessionIds(workspaceId: string, member: string | null, filters = empty) {
  return sql`SELECT s.id FROM "CompletedTimerSession" s
    ${
      member
        ? sql`JOIN "ProjectTimerRequest" r ON r."workspaceId" = s."workspaceId"
      AND r."requestKey" = s."startRequestKey" AND r."timerUserId" = ${member}::uuid`
        : empty
    }
    WHERE s."workspaceId" = ${workspaceId}::uuid ${filters}`;
}
