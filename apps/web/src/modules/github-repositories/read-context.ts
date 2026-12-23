import "server-only";
import { ProjectIdParams } from "@devws/contracts";
import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { type Principal } from "@/modules/workspaces/authorization";
import { slotSelect } from "./connection";

export const savedSelect = {
  ...slotSelect,
  installationId: true,
  accountId: true,
  accountType: true,
  githubUserId: true,
  visibility: true,
  connectionId: true,
  recheckAt: true,
};
export type Saved = Prisma.ProjectGitHubRepositoryGetPayload<{ select: typeof savedSelect }>;

type Row = Saved & {
  workspace: string;
  role: string;
  team: boolean;
  owned: boolean;
  connectorOwner: boolean;
  connectorVersion: string | null;
  membershipVersion: string | null;
  live: boolean;
  project: string | null;
  archivedAt: Date | null;
  started: Date;
  paused: boolean;
  active: boolean;
};

// Only removal changes an item. Its primary key and composite parent foreign
// key identify the original target through both authorization statements.
export type OpenItem = { id: string } & (
  { link: true; sessionId: string } | { taskId: string } | { sessionId: string }
);
function activeItem(item?: OpenItem) {
  if (!item) return Prisma.sql`true`;
  if ("link" in item)
    return Prisma.sql`EXISTS (SELECT FROM "CompletedTimerSessionPullRequest" l
      WHERE l.id = ${item.id}::uuid AND l."sessionId" = ${item.sessionId}::uuid
        AND l."workspaceId" = p."workspaceId" AND l."projectId" = p.id AND l."removedAt" IS NULL)`;
  const parent =
    "taskId" in item
      ? Prisma.sql`a."taskId" = ${item.taskId}::uuid`
      : Prisma.sql`a."sessionId" = ${item.sessionId}::uuid`;
  return Prisma.sql`EXISTS (SELECT FROM "GitHubAttachment" a
    WHERE a.id = ${item.id}::uuid AND ${parent}
      AND a."workspaceId" = p."workspaceId" AND a."projectId" = p.id AND a."removedAt" IS NULL)`;
}

// Match project read access. Check the caller and connector in the same snapshot
// as the project, even when the caller can only read the connection.
export async function readContext(
  principal: Principal,
  workspace: string,
  projectId: string,
  {
    checkPause = false,
    item,
    ownerOnly = false,
    db = getDb(),
  }: {
    checkPause?: boolean;
    item?: OpenItem;
    ownerOnly?: boolean;
    db?: Prisma.TransactionClient;
  } = {},
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  if (!z.uuid().safeParse(workspace).success) throw new ApiError("WORKSPACE_NOT_FOUND");
  const project = ProjectIdParams.shape.projectId.safeParse(projectId).data ?? null;
  const sent = performance.now();
  const [row] = await db.$queryRaw<Row[]>`
    SELECT statement_timestamp() AS started, ${activeItem(item)} AS active, m."workspaceId" AS workspace, m.role,
      w.type='TEAM' AS team, w."ownerId"=m."userId" AS owned, m."membershipVersion",
      connector."userId" IS NOT NULL AS "connectorOwner", connector."membershipVersion" AS "connectorVersion", p.id AS project, p."archivedAt",
      EXISTS (SELECT FROM "Session" s WHERE s.id = ${principal.sessionId}::uuid
        AND s."userId" = m."userId" AND s."expiresAt" > statement_timestamp()) AS live,
      ${checkPause} AND EXISTS (SELECT FROM "GitHubPause" r
        WHERE r.key = slot."appId" || '|' || slot."installationId"
          AND r.deadline > statement_timestamp()) AS paused,
      slot."workspaceId", slot."projectId", slot.revision, slot.binding, slot."repositoryId",
      slot.name, slot.url, slot."verifiedAt", slot."accessLost", slot."appId", slot."lossReason",
      slot."connectedBy", slot."listPermissions", slot."permissionsRevision", slot."installationId",
      slot."accountId", slot."accountType", slot."githubUserId", slot.visibility, slot."connectionId",
      -- A transfer back to the connector must invalidate even a recent check.
      greatest(slot."recheckAt", CASE WHEN w.type='TEAM' AND w."updatedAt" <= statement_timestamp() THEN w."updatedAt" END) AS "recheckAt"
    FROM "WorkspaceMember" m
    JOIN "Workspace" w ON w.id = m."workspaceId"
    LEFT JOIN "Project" p ON p."workspaceId" = w.id AND p.id = ${project}::uuid
    LEFT JOIN "ProjectGitHubRepository" slot ON slot."workspaceId" = p."workspaceId" AND slot."projectId" = p.id
    LEFT JOIN "WorkspaceMember" connector ON connector."workspaceId"=m."workspaceId"
      AND connector."userId"=slot."connectedBy" AND connector."userId"=w."ownerId" AND connector.role='OWNER'
    WHERE m."workspaceId" = ${workspace}::uuid AND m."userId" = ${principal.userId}::uuid`;
  if (!row) throw new ApiError("WORKSPACE_NOT_FOUND");
  if (ownerOnly || !row.team) {
    if (row.role !== "OWNER") throw new ApiError("FORBIDDEN");
    if (!row.owned) throw new ApiError("WORKSPACE_NOT_FOUND");
  }
  if (!row.project) throw new ApiError("NOT_FOUND");
  if (!row.live) throw new ApiError("UNAUTHENTICATED");
  if (!row.active) throw new ApiError("NOT_FOUND");
  return {
    principal,
    workspaceId: row.workspace,
    team: row.team,
    owner: row.owned && row.role === "OWNER",
    membershipVersion: row.membershipVersion,
    connectorOwner: row.connectorOwner,
    connectorVersion: row.connectorVersion,
    project: { archivedAt: row.archivedAt },
    slot: row.revision === null ? null : (row as Saved),
    started: row.started,
    sent,
    paused: row.paused,
  };
}
export type Context = Awaited<ReturnType<typeof readContext>>;
