import "server-only";
import { DEFAULT_PAGE_LIMIT, type ListClientsQuery } from "@devws/contracts";
import { decodeCursor, encodeCursor } from "@/lib/api/cursor";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";
import type { Principal } from "@/modules/workspaces/authorization";
import { requireWorkspaceOwner } from "@/modules/workspaces/team-owner";

const clientFields = { id: true, name: true } as const;
const orderBy = [{ name: "asc" }, { id: "asc" }] satisfies Prisma.ClientOrderByWithRelationInput[];

async function clientReadScope(principal: Principal, requestedWorkspaceId: string) {
  const db = getDb();
  const { workspaceId, userId } = await requireWorkspaceOwner(db, principal, requestedWorkspaceId);
  return {
    db,
    where: {
      workspaceId,
      workspace: { ownerId: userId, members: { some: { userId, role: "OWNER" as const } } },
    },
  };
}

export async function listClients(principal: Principal, requestedWorkspaceId: string) {
  const { db, where } = await clientReadScope(principal, requestedWorkspaceId);
  return db.client.findMany({ where, select: clientFields, orderBy });
}

export async function listClientPage(
  principal: Principal,
  requestedWorkspaceId: string,
  query: ListClientsQuery,
) {
  const { db, where } = await clientReadScope(principal, requestedWorkspaceId);
  const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
  const cursor = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
  const after =
    cursor === undefined
      ? undefined
      : await db.client.findFirst({ where: { ...where, id: cursor }, select: clientFields });
  if (after === null) {
    throw new ApiError("VALIDATION_ERROR", {
      details: [{ path: ["cursor"], code: "invalid_cursor" }],
    });
  }
  const rows = await db.client.findMany({
    where:
      after === undefined
        ? where
        : {
            ...where,
            name: { gte: after.name },
            OR: [{ name: { gt: after.name } }, { name: after.name, id: { gt: after.id } }],
          },
    select: clientFields,
    orderBy,
    take: limit + 1,
  });
  const items = rows.slice(0, limit);
  return {
    items,
    pagination: { nextCursor: rows.length > limit ? encodeCursor(items[limit - 1]!.id) : null },
  };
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
