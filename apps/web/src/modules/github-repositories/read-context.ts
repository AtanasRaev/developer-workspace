import "server-only";
import { ProjectIdParams } from "@devws/contracts";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { personalOwnerFilter, type Principal } from "@/modules/workspaces/authorization";
import { slotSelect } from "./connection";

export const savedSelect = {
  ...slotSelect,
  installationId: true,
  accountId: true,
  accountType: true,
  githubUserId: true,
  visibility: true,
  connectionRevision: true,
};
export type Saved = Prisma.ProjectGitHubRepositoryGetPayload<{ select: typeof savedSelect }>;

type Row = Saved & {
  workspace: string;
  role: string;
  owned: boolean;
  live: boolean;
  project: string | null;
  archivedAt: Date | null;
  started: Date;
  paused: boolean;
};

// Use the membership's workspace ID for both joins. Keep the error order of
// requirePersonalWorkspaceOwner, even for an invalid or foreign project.
export async function readContext(
  principal: Principal,
  workspace: string,
  projectId: string,
  checkPause = false,
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  if (!z.uuid().safeParse(workspace).success) throw new ApiError("WORKSPACE_NOT_FOUND");
  const project = ProjectIdParams.shape.projectId.safeParse(projectId).data ?? null;
  const owner = personalOwnerFilter(principal.userId);
  const sent = performance.now();
  const [row] = await getDb().$queryRaw<Row[]>`
    SELECT statement_timestamp() AS started, m."workspaceId" AS workspace, m.role,
      w.id IS NOT NULL AS owned, p.id AS project, p."archivedAt",
      EXISTS (SELECT FROM "Session" s WHERE s.id = ${principal.sessionId}::uuid
        AND s."userId" = m."userId" AND s."expiresAt" > statement_timestamp()) AS live,
      ${checkPause} AND EXISTS (SELECT FROM "RateLimit" r
        WHERE r.key = 'github|pause|' || slot."appId" || '|' || slot."installationId"
          AND r."lastRequest" > extract(epoch FROM statement_timestamp()) * 1000) AS paused,
      slot."workspaceId", slot."projectId", slot.revision, slot.binding, slot."repositoryId",
      slot.name, slot.url, slot."verifiedAt", slot."accessLost", slot."appId", slot."lossReason",
      slot."connectedBy", slot."listPermissions", slot."permissionsCheckedAt", slot."installationId",
      slot."accountId", slot."accountType", slot."githubUserId", slot.visibility, slot."connectionRevision"
    FROM "WorkspaceMember" m
    LEFT JOIN "Workspace" w ON w.id = m."workspaceId"
      AND w."ownerId" = ${owner.workspace.ownerId}::uuid AND w.type = ${owner.workspace.type}::"WorkspaceType"
    LEFT JOIN "Project" p ON p."workspaceId" = w.id AND p.id = ${project}::uuid
    LEFT JOIN "ProjectGitHubRepository" slot ON slot."workspaceId" = p."workspaceId" AND slot."projectId" = p.id
    WHERE m."workspaceId" = ${workspace}::uuid AND m."userId" = ${principal.userId}::uuid`;
  if (!row) throw new ApiError("WORKSPACE_NOT_FOUND");
  if (row.role !== owner.role) throw new ApiError("FORBIDDEN");
  if (!row.owned) throw new ApiError("WORKSPACE_NOT_FOUND");
  if (!row.project) throw new ApiError("NOT_FOUND");
  if (!row.live) throw new ApiError("UNAUTHENTICATED");
  return {
    principal,
    workspaceId: row.workspace,
    project: { archivedAt: row.archivedAt },
    slot: row.revision === null ? null : row,
    started: row.started,
    sent,
    paused: row.paused,
  };
}
export type Context = Awaited<ReturnType<typeof readContext>>;
