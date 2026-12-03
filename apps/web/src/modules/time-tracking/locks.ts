import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";

export const timeWriteTransaction = {
  isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
};

export async function lockWorkspaceForTimeWrite(
  transaction: Prisma.TransactionClient,
  workspaceId: string,
): Promise<void> {
  const [workspace] = await transaction.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Workspace" WHERE "id" = ${workspaceId}::uuid FOR NO KEY UPDATE
  `;
  if (!workspace) throw new ApiError("WORKSPACE_NOT_FOUND");
}

/** Lock the project after the workspace. Its archive state stays stable through commit. */
export async function lockTimeProject(
  transaction: Prisma.TransactionClient,
  workspaceId: string,
  projectId: string,
) {
  const [project] = await transaction.$queryRaw<{ archivedAt: Date | null }[]>`
    SELECT "archivedAt"
    FROM "Project"
    WHERE "workspaceId" = ${workspaceId}::uuid AND "id" = ${projectId}::uuid
    FOR SHARE
  `;
  if (!project) throw new ApiError("NOT_FOUND");
  return project;
}
