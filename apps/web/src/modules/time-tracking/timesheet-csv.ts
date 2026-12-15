import "server-only";
import type { TimesheetCsvQuery } from "@devws/contracts";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import type { Principal } from "@/modules/workspaces/authorization";
import { requireWorkspaceOwner } from "@/modules/workspaces/team-owner";

import { MAX_SAVED_ENTRY_RANGE_DAYS, savedEntryUtcInterval } from "./saved-entry-range";

const MAX_ROWS = 10_000;

function projectCell(name: string): string {
  // Some spreadsheets ignore spaces and control characters before a formula.
  const startsWithTrigger = /^[\s\p{Cc}\p{Cf}]*[=+@＝＋－＠\t\r\n-]/u.test(name);
  const text = startsWithTrigger ? `'${name}` : name;
  return `"${text.replaceAll('"', '""')}"`;
}

export async function exportTimesheetCsv(
  principal: Principal,
  requestedWorkspaceId: string,
  query: TimesheetCsvQuery,
): Promise<string> {
  // Take the ownership check and entry read from the same database snapshot.
  const rows = await getDb().$transaction(
    async (db) => {
      const { workspaceId } = await requireWorkspaceOwner(db, principal, requestedWorkspaceId);
      const { start, end, days } = savedEntryUtcInterval(query);
      if (days <= 0) {
        throw new ApiError("VALIDATION_ERROR", {
          details: [{ path: ["end"], code: "reversed_range" }],
        });
      }
      if (days > MAX_SAVED_ENTRY_RANGE_DAYS) throw new ApiError("TIMESHEET_EXPORT_LIMIT");

      return db.timeEntry.findMany({
        where: { workspaceId, startsAt: { gte: start, lt: end } },
        orderBy: [{ startsAt: "asc" }, { id: "asc" }],
        take: MAX_ROWS + 1,
        select: {
          project: { select: { name: true } },
          startsAt: true,
          endsAt: true,
          billable: true,
        },
      });
    },
    { isolationLevel: "RepeatableRead" },
  );
  if (rows.length > MAX_ROWS) throw new ApiError("TIMESHEET_EXPORT_LIMIT");

  const lines = ["Project,Work date (UTC),Duration (seconds),Billable"];
  for (const { project, startsAt, endsAt, billable } of rows) {
    const date = startsAt.toISOString().slice(0, 10);
    const seconds = (endsAt.getTime() - startsAt.getTime()) / 1000;
    lines.push(`${projectCell(project.name)},${date},${seconds},${billable === true}`);
  }
  return `${lines.join("\r\n")}\r\n`;
}
