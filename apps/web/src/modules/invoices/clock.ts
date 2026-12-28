import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { localCalendar } from "@/lib/calendar-range";

export async function invoiceClock(
  db: Prisma.TransactionClient,
  userId: string,
  operation: "read" | "finalize",
) {
  // Reads use the payment transaction time. Finalization needs the time after the workspace lock.
  const instant =
    operation === "read" ? Prisma.sql`transaction_timestamp()` : Prisma.sql`clock_timestamp()`;
  const [clock] = await db.$queryRaw<[{ now: Date; timezone: string }]>`
    SELECT ${instant} AS now, coalesce((SELECT timezone FROM "UserPreferences" WHERE "userId" = ${userId}::uuid), 'UTC') AS timezone
  `;
  return clock;
}

export function isPastDueDate(date: Date, clock: { now: Date; timezone: string }) {
  const { local } = localCalendar(clock.now, clock.timezone);
  return date.toISOString().slice(0, 10) < local.toPlainDate().toString();
}
