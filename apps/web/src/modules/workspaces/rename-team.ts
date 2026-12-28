import "server-only";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import type { Principal } from "./authorization";
import { getWorkspaceDetail } from "./queries";
import { requireTeamOwner } from "./team-owner";

export async function renameTeamWorkspace(principal: Principal, id: string, name: string) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  return getDb().$transaction(async (db) => {
    const workspaceId = await requireTeamOwner(db, principal, id, true);
    await db.workspace.updateMany({
      where: { id: workspaceId, name: { not: name } },
      data: { name },
    });
    return getWorkspaceDetail({ workspaceId, userId: principal.userId, role: "OWNER" }, db);
  });
}
