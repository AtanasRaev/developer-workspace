import "server-only";
import type { Prisma } from "@/generated/prisma/client";

/** Hold the shared per-user lock for the transaction that changes a plan grant. */
export async function lockPlanGrants(tx: Prisma.TransactionClient, userId: string) {
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtextextended('plan-grant:' || (${userId}::uuid)::text, 0))
  `;
}

/** Read the database time after the lock is acquired. */
export async function planDatabaseTime(tx: Prisma.TransactionClient) {
  const [row] = await tx.$queryRaw<
    [{ now: Date }]
  >`SELECT date_trunc('milliseconds', GREATEST(now(), statement_timestamp())) AS now`;
  return row.now;
}
