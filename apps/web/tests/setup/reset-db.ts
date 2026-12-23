import type { PrismaClient } from "@/generated/prisma/client";
import { assertConnectedToTestDatabase } from "../../prisma/db-target-guard";

/** Deletes all application data. Runs only after the connected database passes the guard. */
export async function resetTestDatabase(db: PrismaClient): Promise<void> {
  const [row] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
  assertConnectedToTestDatabase(row?.name ?? "");
  await db.$executeRaw`TRUNCATE TABLE "Session", "Account", "Verification", "RateLimit", "GitHubPause", "WorkspaceMember", "Workspace", "UserPreferences", "User", "InvoicePaymentRecordId", "PlatformAuditEvent", "ProcessedStripeEvent" CASCADE`;
}
