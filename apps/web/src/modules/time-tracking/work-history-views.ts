import "server-only";
import {
  WORK_VIEW_MAX_DAYS,
  type SearchAllWorkHistoryInput,
  type WorkDays,
  type WorkIntervals,
} from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import type { calendarRange } from "@/lib/calendar-range";
import { cursorFor, type CursorKey } from "@/lib/search";
import { projectObject } from "@/modules/projects/display";
import {
  calendarDates,
  dailyCalendar,
  dailyReport,
  dailySeries,
  splitWork,
  type DailyRow,
} from "./daily-work";
import { historyJoins, matchedWork } from "./work-history-query";
import type { WorkScope } from "./work-read";

const { sql, empty } = Prisma;
type Project = Omit<WorkDays["projects"][number], "days">;
type Interval = Omit<WorkIntervals["items"][number], "date"> & { day: number; entryId: string };

export async function ownedWorkView(
  db: Prisma.TransactionClient,
  scope: WorkScope,
  query: SearchAllWorkHistoryInput,
  range: ReturnType<typeof calendarRange>,
  cursor: { after?: CursorKey; binding: string; access: string },
): Promise<WorkDays | WorkIntervals> {
  const {
    range: calendar,
    dates,
    edges,
  } = dailyCalendar(range, calendarDates(range, WORK_VIEW_MAX_DAYS));
  const common = { ...calendar, scope: "owned" as const };
  const { matched, overlaps, matches } = matchedWork(scope, query, range, {
    owner: true,
    members: false,
    billingTotals: false,
  });
  const source = sql`
    SELECT e."workspaceId", e."projectId", e."startsAt",e."endsAt",e.billable,e.owner,
      e.id AS "entryId", coalesce(e."completedSessionId",e.id) AS id, e."completedSessionId" IS NOT NULL AS session
    FROM visible e WHERE e.owner AND ${overlaps} ${matches}`;
  const split = sql`${matched}, ${splitWork(source, edges)}`;
  // A missing caller must not look like a valid empty result.
  async function rows<T>(body: Prisma.Sql) {
    const [result] = await db.$queryRaw<{ items: T[] | null }[]>(sql`
      ${split}, results AS (${body})
      SELECT (SELECT json_agg(results) FROM results) AS items FROM caller`);
    if (!result) throw new ApiError("UNAUTHENTICATED");
    return result.items ?? [];
  }
  if (query.view === "days") {
    const series = await rows<DailyRow<Project>>(sql`WITH ${dailySeries(true, true)}`);
    return { ...common, view: "days", ...dailyReport(dates, series, true) };
  }

  // A saved entry has a unique ID across workspaces. Its pieces have distinct starts.
  const { after, access, binding } = cursor;
  const intervals = await rows<Interval>(sql`
    WITH page AS (
      SELECT * FROM work
      ${after ? sql`WHERE ("startedAt","entryId") > (${after.instant}::timestamptz,${after.id}::uuid)` : empty}
      ORDER BY "startedAt","entryId" LIMIT 51
    )
    SELECT h.day,h."entryId",h."startedAt",h."endedAt",h.seconds,h.billable,h.id,
      CASE WHEN h.session THEN 'session' ELSE 'entry' END AS kind,
      jsonb_build_object('id',a.id,'name',a.name) AS workspace, ${projectObject(sql`pr`, true)} AS project,
      coalesce(s.description,e.description) AS description,
      CASE WHEN t.id IS NOT NULL THEN jsonb_build_object('id',t.id,'title',t.title,'archived',t."archivedAt" IS NOT NULL) END AS task
    ${historyJoins(true, true)}
    WHERE a.owner ORDER BY h."startedAt",h."entryId"`);
  const page = intervals.slice(0, 50);
  const last = page.at(-1);
  const nextCursor =
    last && intervals.length > page.length
      ? access +
        cursorFor(binding + access, {
          instant: new Date(last.startedAt),
          id: last.entryId,
          flag: last.kind === "session",
        })
      : null;
  const items = page.map(({ day, entryId, startedAt, endedAt, ...row }) => {
    void entryId;
    return {
      ...row,
      date: dates[day - 1]!,
      startedAt: new Date(startedAt).toISOString(),
      endedAt: new Date(endedAt).toISOString(),
    };
  });
  return { ...common, view: "intervals", items, nextCursor };
}
