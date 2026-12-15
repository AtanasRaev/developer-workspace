import "server-only";
import type { SavedEntryDateRange } from "@devws/contracts";

const DAY_MS = 86_400_000;
export const MAX_SAVED_ENTRY_RANGE_DAYS = 366;

export function savedEntryUtcInterval(query: SavedEntryDateRange) {
  const start = new Date(`${query.start}T00:00:00Z`);
  const end = new Date(Date.parse(`${query.end}T00:00:00Z`) + DAY_MS);
  return { start, end, days: (end.getTime() - start.getTime()) / DAY_MS };
}
