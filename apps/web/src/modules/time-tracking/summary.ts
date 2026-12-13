import "server-only";
import { createHash } from "node:crypto";
import { DEFAULT_PAGE_LIMIT, type TimeSummary, type TimeSummaryQuery } from "@devws/contracts";
import { TimeEntryId } from "@devws/contracts/time-entry-values";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { emptyEarnings, readEarningsTotals } from "@/modules/finance/summary-totals";
import type { Principal } from "@/modules/workspaces/authorization";
import { requireWorkspaceOwner } from "@/modules/workspaces/team-owner";
import { resolveCalendarWeek } from "./calendar-dates";
import { timeSummarySql, type SummaryQueryRow } from "./summary-query";

type CursorName = "projectCursor" | "entryCursor";

interface CursorScope {
  name: CursorName;
  workspaceId: string;
  timeZone: string;
  date: string;
}

function invalidCursor(name: CursorName): ApiError {
  return new ApiError("VALIDATION_ERROR", { details: [{ path: [name], code: "invalid_cursor" }] });
}

function encodeCursor({ name, workspaceId, timeZone, date }: CursorScope, id: string): string {
  // The digest binds the cursor to its query. It does not grant access to any row.
  const digest = createHash("sha256")
    .update(JSON.stringify([name, workspaceId, timeZone, date, id]))
    .digest("base64url");
  return Buffer.from(`${id}:${digest}`, "utf8").toString("base64url");
}

function cursorId(scope: CursorScope, cursor: string | undefined): string | null {
  if (cursor === undefined) return null;
  const id = Buffer.from(cursor, "base64url").toString("utf8").split(":")[0];
  if (
    !id ||
    id !== id.toLowerCase() ||
    !TimeEntryId.safeParse(id).success ||
    encodeCursor(scope, id) !== cursor
  ) {
    throw invalidCursor(scope.name);
  }
  return id;
}

function readPage<Item>(
  rows: Item[],
  limit: number,
  encode: (item: Item) => string,
): { items: Item[]; nextCursor: string | null } {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return { items, nextCursor: last && rows.length > limit ? encode(last) : null };
}

async function readSummary(
  transaction: Prisma.TransactionClient,
  workspaceId: string,
  team: boolean,
  query: TimeSummaryQuery,
  week: Awaited<ReturnType<typeof resolveCalendarWeek>>,
): Promise<TimeSummary> {
  const selectedDay = week.days.findIndex(({ date }) => date === week.selectedDate);
  if (selectedDay < 0) throw new Error("Selected day is outside the calendar week.");

  const limit = query.limit ?? DEFAULT_PAGE_LIMIT;
  const projectScope: CursorScope = {
    name: "projectCursor",
    workspaceId,
    timeZone: week.timeZone,
    date: week.startDate,
  };
  const entryScope: CursorScope = {
    ...projectScope,
    name: "entryCursor",
    date: week.selectedDate,
  };
  const projectCursorId = cursorId(projectScope, query.projectCursor);
  const entryCursorId = cursorId(entryScope, query.entryCursor);
  const [row] = await transaction.$queryRaw<SummaryQueryRow[]>(
    timeSummarySql(
      workspaceId,
      team,
      week.days,
      selectedDay,
      limit,
      projectCursorId,
      entryCursorId,
    ),
  );
  if (!row) throw new Error("Missing Time summary.");
  if (!row.projectCursorValid) throw invalidCursor("projectCursor");
  if (!row.entryCursorValid) throw invalidCursor("entryCursor");

  const totals = new Map(row.totals.map(({ day, seconds }) => [day, seconds]));
  const earnings = readEarningsTotals(row.earnings);
  const workspaceEarnings = earnings.get(null) ?? emptyEarnings();
  const projects = row.projects.map((project) => {
    const projectEarnings = earnings.get(project.projectId) ?? emptyEarnings();
    return { ...project, weekEarnings: projectEarnings.week, dayEarnings: projectEarnings.day };
  });
  const days = week.days.map(({ date }, index) => ({
    date,
    durationSeconds: totals.get(index) ?? 0,
  }));
  return {
    timeZone: week.timeZone,
    timeZoneFallback: week.timeZoneFallback,
    today: week.today,
    selectedDate: week.selectedDate,
    week: {
      startDate: week.startDate,
      endDate: week.endDate,
      previousDate: week.previousDate,
      nextDate: week.nextDate,
      durationSeconds: days.reduce((sum, day) => sum + day.durationSeconds, 0),
      earnings: workspaceEarnings.week,
      days,
    },
    selectedDay: {
      durationSeconds: totals.get(selectedDay) ?? 0,
      earnings: workspaceEarnings.day,
      entries: readPage(row.entries, limit, ({ id }) => encodeCursor(entryScope, id)),
    },
    projects: readPage(projects, limit, ({ projectId }) => encodeCursor(projectScope, projectId)),
  };
}

export async function getTimeSummary(
  principal: Principal,
  requestedWorkspaceId: string,
  query: TimeSummaryQuery,
): Promise<TimeSummary> {
  const db = getDb();
  const access = await requireWorkspaceOwner(db, principal, requestedWorkspaceId);
  const [preferences] = await db.$queryRaw<{ timeZone: string; databaseNow: Date }[]>`
    SELECT "timezone" AS "timeZone", clock_timestamp() AS "databaseNow"
    FROM "UserPreferences" WHERE "userId" = ${access.userId}::uuid
  `;
  if (!preferences) throw new Error("User preferences are missing.");

  let timeZone = preferences.timeZone;
  const databaseNow = preferences.databaseNow;
  // Resolve the date ranges without holding a database connection. Verify the input in the
  // read snapshot. If it changed meanwhile, resolve again using the new time zone.
  for (let attempt = 0; attempt < 2; attempt++) {
    const week = await resolveCalendarWeek(query.date, databaseNow, timeZone);
    const result = await db.$transaction(
      async (transaction) => {
        await transaction.$executeRaw`SET TRANSACTION READ ONLY`;
        const { workspaceId, userId, type } = await requireWorkspaceOwner(
          transaction,
          principal,
          requestedWorkspaceId,
        );
        const current = await transaction.userPreferences.findUnique({
          where: { userId },
          select: { timezone: true },
        });
        if (!current) throw new Error("User preferences are missing.");
        if (timeZone !== current.timezone) return { timeZone: current.timezone };
        return {
          summary: await readSummary(transaction, workspaceId, type === "TEAM", query, week),
        };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    if (result.summary) return result.summary;
    timeZone = result.timeZone;
  }
  throw new Error("The time zone changed during the Time summary read.");
}
