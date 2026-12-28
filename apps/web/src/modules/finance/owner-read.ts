import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import type { Principal } from "@/modules/workspaces/authorization";
import { requireWorkspaceOwner } from "@/modules/workspaces/team-owner";

export async function ownerRead<T>(
  principal: Principal,
  requestedId: string,
  read: (db: Prisma.TransactionClient, workspaceId: string, userId: string) => Promise<T>,
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  return getDb().$transaction(
    async (db) => {
      await db.$executeRaw`SET TRANSACTION READ ONLY`;
      const { workspaceId, userId } = await requireWorkspaceOwner(db, principal, requestedId);
      const [session] = await db.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "Session" WHERE id=${principal.sessionId}::uuid AND "userId"=${userId}::uuid AND "expiresAt">transaction_timestamp()`;
      if (!session) throw new ApiError("UNAUTHENTICATED");
      return read(db, workspaceId, userId);
    },
    { isolationLevel: "RepeatableRead" },
  );
}
