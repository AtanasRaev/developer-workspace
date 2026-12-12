import "server-only";
import { createHash } from "node:crypto";
import type { CreateTeamWorkspaceInput, WorkspaceDetail } from "@devws/contracts";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { isUniqueViolation } from "@/lib/prisma-errors";
import type { Principal } from "@/modules/workspaces/authorization";

export async function createTeamWorkspace(
  principal: Principal,
  { name, creationKey }: CreateTeamWorkspaceInput,
): Promise<WorkspaceDetail> {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  const { userId } = principal;
  // The unique slug makes the creation key local to this owner without a new column.
  const digest = createHash("sha256")
    .update(`${userId}:${creationKey.toLowerCase()}`)
    .digest("hex");
  try {
    const workspace = await getDb().workspace.create({
      data: {
        name,
        slug: `t-${digest}`,
        type: "TEAM",
        ownerId: userId,
        members: { create: { userId, role: "OWNER" } },
      },
      select: { id: true, name: true, slug: true, type: true, ownerId: true, createdAt: true },
    });
    return { ...workspace, role: "OWNER", createdAt: workspace.createdAt.toISOString() };
  } catch (error) {
    if (isUniqueViolation(error, "Workspace_slug_key")) throw new ApiError("CONFLICT");
    throw error;
  }
}
