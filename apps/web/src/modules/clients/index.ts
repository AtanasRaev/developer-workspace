import "server-only";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import type { Principal } from "@/modules/workspaces/authorization";
import { requireWorkspaceOwner } from "@/modules/workspaces/team-owner";

const clientFields = { id: true, name: true } as const;

export async function listClients(principal: Principal, requestedWorkspaceId: string) {
  const db = getDb();
  const { workspaceId, userId } = await requireWorkspaceOwner(db, principal, requestedWorkspaceId);
  return db.client.findMany({
    where: {
      workspaceId,
      workspace: { ownerId: userId, members: { some: { userId, role: "OWNER" } } },
    },
    select: clientFields,
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
}

export async function createClient(
  principal: Principal,
  requestedWorkspaceId: string,
  name: string,
) {
  return getDb().$transaction(async (db) => {
    const { workspaceId } = await requireWorkspaceOwner(db, principal, requestedWorkspaceId, true);
    return db.client.create({ data: { workspaceId, name }, select: clientFields });
  });
}

export async function renameClient(
  principal: Principal,
  requestedWorkspaceId: string,
  clientId: string,
  name: string,
) {
  return getDb().$transaction(async (db) => {
    const { workspaceId } = await requireWorkspaceOwner(db, principal, requestedWorkspaceId, true);
    const [client] = await db.client.updateManyAndReturn({
      where: { workspaceId, id: clientId },
      data: { name },
      select: clientFields,
    });
    if (!client) throw new ApiError("NOT_FOUND");
    return client;
  });
}
