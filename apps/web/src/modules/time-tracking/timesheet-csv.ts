import "server-only";
import type { TimesheetCsvQuery } from "@devws/contracts";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import type { Principal } from "@/modules/workspaces/authorization";
import { requireWorkspaceOwner } from "@/modules/workspaces/team-owner";

import { MAX_SAVED_ENTRY_RANGE_DAYS, savedEntryUtcInterval } from "./saved-entry-range";

const MAX_ROWS = 10_000;

interface TimesheetRow {
  projectName: string;
  workDate: string;
  seconds: bigint;
  billable: boolean | null;
}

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

      return db.$queryRaw<TimesheetRow[]>`
        SELECT project.name AS "projectName", entry.billable,
               to_char(entry."startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS "workDate",
               EXTRACT(EPOCH FROM entry."endsAt" - entry."startsAt")::bigint AS seconds
        FROM "TimeEntry" entry
        JOIN "Project" project ON project."workspaceId" = entry."workspaceId"
          AND project.id = entry."projectId"
        WHERE entry."workspaceId" = ${workspaceId}::uuid
          AND entry."startsAt" >= ${start} AND entry."startsAt" < ${end}
        ORDER BY entry."startsAt", entry.id
        LIMIT ${MAX_ROWS + 1}
      `;
    },
    { isolationLevel: "RepeatableRead" },
  );
  if (rows.length > MAX_ROWS) throw new ApiError("TIMESHEET_EXPORT_LIMIT");

  const lines = ["Project,Work date (UTC),Duration (seconds),Billable"];
  for (const { projectName, workDate, seconds, billable } of rows) {
    lines.push(`${projectCell(projectName)},${workDate},${seconds},${billable === true}`);
  }
  return `${lines.join("\r\n")}\r\n`;
}
