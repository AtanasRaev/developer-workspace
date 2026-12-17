import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import type { Principal } from "@/modules/workspaces/authorization";

export function findAddressAccounts(db: Prisma.TransactionClient, email: string, lock = false) {
  return db.$queryRaw<
    { id: string; email: string; emailVerified: boolean; addressVersion: number }[]
  >`
    SELECT id, email, "emailVerified", "addressVersion" FROM "User"
    WHERE lower(email COLLATE "C") = ${email}
    ORDER BY id LIMIT 2 ${lock ? Prisma.sql`FOR NO KEY UPDATE` : Prisma.empty}
  `;
}

export async function lockAccount(db: Prisma.TransactionClient, userId: string) {
  const [user] = await db.$queryRaw<
    { email: string; emailVerified: boolean; addressVersion: number }[]
  >`
    SELECT email, "emailVerified", "addressVersion" FROM "User"
    WHERE id = ${userId}::uuid FOR NO KEY UPDATE
  `;
  return user;
}

export async function lockCredentialIssuer(db: Prisma.TransactionClient, principal: Principal) {
  if (
    principal.authMethod !== "session" ||
    !(await lockAccount(db, principal.userId))?.emailVerified ||
    !(await db.session.findFirst({
      where: { id: principal.sessionId, userId: principal.userId, expiresAt: { gt: new Date() } },
      select: { id: true },
    }))
  ) {
    throw new ApiError("UNAUTHENTICATED");
  }
}
