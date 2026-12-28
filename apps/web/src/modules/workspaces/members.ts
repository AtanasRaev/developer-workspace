import "server-only";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_PAGE_LIMIT,
  type LeaveTeamInput,
  type ListWorkspacesQuery,
  type RemoveTeamMemberInput,
  type TransferTeamOwnershipInput,
} from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { decodeCursor, encodeCursor } from "@/lib/api/cursor";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { closeDepartingTeamTimer } from "@/modules/time-tracking/timer";
import {
  requireWorkspaceMember,
  requireWorkspaceRole,
  type Principal,
} from "@/modules/workspaces/authorization";

import { requireTeamOwner } from "./team-owner";

export async function listTeamMembers(
  principal: Principal,
  requestedWorkspaceId: string,
  query: ListWorkspacesQuery,
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");

  return getDb().$transaction(
    async (db) => {
      const { workspaceId, userId } = await requireWorkspaceRole(
        principal,
        requestedWorkspaceId,
        ["OWNER"],
        db,
      );
      const workspace = await db.workspace.findFirst({
        where: { id: workspaceId, type: "TEAM", ownerId: userId },
        select: { name: true },
      });
      if (!workspace) throw new ApiError("WORKSPACE_NOT_FOUND");

      const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
      const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
      if (
        after !== undefined &&
        !(await db.workspaceMember.findUnique({
          where: { workspaceId_userId: { workspaceId, userId: after } },
          select: { userId: true },
        }))
      ) {
        throw new ApiError("VALIDATION_ERROR", {
          details: [{ path: ["cursor"], code: "invalid_cursor" }],
        });
      }

      const rows = await db.workspaceMember.findMany({
        where: { workspaceId, ...(after === undefined ? {} : { userId: { gt: after } }) },
        orderBy: { userId: "asc" },
        take: limit + 1,
        select: {
          userId: true,
          role: true,
          membershipVersion: true,
          user: { select: { name: true } },
        },
      });
      const items = rows.slice(0, limit).map(({ userId, role, membershipVersion, user }) => ({
        userId,
        name: user.name,
        role,
        membershipVersion,
      }));
      const last = items.at(-1);
      return {
        workspaceId,
        workspaceName: workspace.name,
        items,
        pagination: { nextCursor: last && rows.length > limit ? encodeCursor(last.userId) : null },
      };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
  );
}

export async function removeTeamMember(
  principal: Principal,
  requestedWorkspaceId: string,
  input: RemoveTeamMemberInput,
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");

  return getDb().$transaction(async (db) => {
    const workspaceId = await requireTeamOwner(db, principal, requestedWorkspaceId, true);
    if (input.userId === principal.userId) throw new ApiError("CONFLICT");

    return deleteTeamMembership(db, workspaceId, input);
  });
}

export async function leaveTeam(
  principal: Principal,
  requestedWorkspaceId: string,
  { membershipVersion }: LeaveTeamInput,
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");

  return getDb().$transaction(async (db) => {
    const { workspaceId, userId } = await requireWorkspaceMember(
      principal,
      requestedWorkspaceId,
      db,
    );
    const [team] = await db.$queryRaw<{ ownerId: string }[]>`
      SELECT "ownerId" FROM "Workspace"
      WHERE id = ${workspaceId}::uuid AND type = 'TEAM'
      FOR NO KEY UPDATE
    `;
    if (!team) throw new ApiError("WORKSPACE_NOT_FOUND");
    if (team.ownerId === userId) throw new ApiError("CONFLICT");
    return deleteTeamMembership(db, workspaceId, { userId, membershipVersion });
  });
}

export async function transferTeamOwnership(
  principal: Principal,
  requestedWorkspaceId: string,
  input: TransferTeamOwnershipInput,
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");

  return getDb().$transaction(async (db) => {
    const workspaceId = await requireTeamOwner(db, principal, requestedWorkspaceId, true);
    const promoted = await db.workspaceMember.updateMany({
      where: { workspaceId, ...input, role: "MEMBER" },
      data: { role: "OWNER", membershipVersion: randomUUID() },
    });
    if (!promoted.count) throw new ApiError("CONFLICT");

    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId, userId: principal.userId } },
      data: { role: "MEMBER", membershipVersion: randomUUID() },
      select: { userId: true },
    });
    await db.$executeRaw`
      UPDATE "Workspace" SET "ownerId" = ${input.userId}::uuid, "updatedAt" = clock_timestamp() WHERE id = ${workspaceId}::uuid
    `;
    return { ownerId: input.userId.toLowerCase() };
  });
}

async function deleteTeamMembership(
  db: Prisma.TransactionClient,
  workspaceId: string,
  { userId, membershipVersion }: RemoveTeamMemberInput,
) {
  const membership = await db.workspaceMember.findFirst({
    where: { workspaceId, userId, role: "MEMBER", membershipVersion },
    select: { userId: true },
  });
  if (!membership) throw new ApiError("CONFLICT");
  await closeDepartingTeamTimer(db, workspaceId, membership.userId);

  // The Team lock keeps the task status and assignment stable until the membership is deleted.
  await db.$executeRaw`
    UPDATE "Task" AS t
    SET "completedAssignees" = COALESCE(t."completedAssignees", '[]'::jsonb) ||
      jsonb_build_array(jsonb_build_object('userId', a."userId", 'name', u.name))
    FROM "TeamTaskAssignment" AS a
    JOIN "User" AS u ON u.id = a."userId"
    JOIN "WorkspaceMember" AS m ON m."workspaceId" = a."workspaceId" AND m."userId" = a."userId"
    WHERE a."workspaceId" = ${workspaceId}::uuid AND a."userId" = ${userId}::uuid
      AND m.role = 'MEMBER' AND m."membershipVersion" IS NOT DISTINCT FROM ${membershipVersion}::uuid
      AND t."workspaceId" = a."workspaceId" AND t."projectId" = a."projectId"
      AND t.id = a."taskId" AND t.status = 'DONE'
      AND NOT (COALESCE(t."completedAssignees", '[]'::jsonb) @>
        jsonb_build_array(jsonb_build_object('userId', a."userId")))
  `;
  const removed = await db.workspaceMember.deleteMany({
    where: { workspaceId, userId, role: "MEMBER", membershipVersion },
  });
  if (!removed.count) throw new ApiError("CONFLICT");
  return { userId };
}
