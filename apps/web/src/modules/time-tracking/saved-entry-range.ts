import "server-only";
import type { SavedEntryDateRange } from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";

const DAY_MS = 86_400_000;
export const MAX_SAVED_ENTRY_RANGE_DAYS = 366;

export function savedEntryUtcInterval(query: SavedEntryDateRange) {
  const start = new Date(`${query.start}T00:00:00Z`);
  const end = new Date(Date.parse(`${query.end}T00:00:00Z`) + DAY_MS);
  // Bind epoch seconds so the bounds do not use the session time zone.
  return {
    start: Prisma.sql`to_timestamp(${start.getTime() / 1000}::double precision)`,
    end: Prisma.sql`to_timestamp(${end.getTime() / 1000}::double precision)`,
    days: (end.getTime() - start.getTime()) / DAY_MS,
  };
}
