import "server-only";
import { projectObject } from "@/modules/projects/display";
import {
  DAILY_WORK_MAX_DAYS,
  DAILY_WORK_MAX_PROJECTS,
  type DailyWork,
  type DailyWorkQuery,
} from "@devws/contracts";
import { Temporal } from "@js-temporal/polyfill";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { firstInstant } from "@/lib/local-calendar";
import { calendarRange } from "@/lib/calendar-range";
import type { Principal } from "@/modules/workspaces/authorization";
import { visibleSessionIds, workEntryScope, workRead } from "./work-read";

const { sql, empty } = Prisma;
type Day = DailyWork["totals"][number];
type Project = DailyWork["projects"][number];
type Piece = [day: number, seconds: number, billable?: number, nonBillable?: number];
export type DailyRow<T = Omit<Project, "days">> = { project: T; pieces: Piece[] };

export function calendarDates({ from, to }: { from: string; to: string }, maxDays?: number) {
  const first = Temporal.PlainDate.from(from);
  const length = first.until(to).days + 1;
  if (length <= 0 || (maxDays !== undefined && length > maxDays))
    throw new ApiError("VALIDATION_ERROR", {
      details: [{ path: ["to"], code: length <= 0 ? "reversed_range" : "range_too_long" }],
    });
  return Array.from({ length }, (_, days) => first.add({ days }));
}

export function dailyCalendar(
  { start, end, ...range }: ReturnType<typeof calendarRange>,
  dates = calendarDates(range),
) {
  const edges = dates.map(
    (date, i) => +(i === 0 ? start : firstInstant(date, range.timeZone)) / 1000,
  );
  edges.push(+end / 1000);
  return { range, dates: dates.map((date) => date.toString()), edges };
}

// The source supplies only visible entries that overlap the range.
export function splitWork(source: Prisma.Sql, edges: number[]) {
  const start = sql`to_timestamp(${edges[0]}::double precision)`;
  const end = sql`to_timestamp(${edges.at(-1)}::double precision)`;
  // Entries have whole seconds. The last second belongs to the last day we need.
  // OFFSET 0 keeps PostgreSQL from repeating the bucket and duration calculations.
  return sql`
    bounds AS (
      SELECT ARRAY(SELECT to_timestamp(t) FROM unnest(${edges}::double precision[]) t) AS edges
    ), entries AS (
      SELECT e.*, width_bucket(greatest(e."startsAt", ${start}), edges) AS first_day
      FROM (${source}) e CROSS JOIN bounds
      OFFSET 0
    ), pieces AS (
      SELECT entries.*, generate_series(first_day, CASE WHEN "endsAt" <= edges[first_day+1]
        THEN first_day ELSE width_bucket(least("endsAt", ${end}) - interval '1 second', edges) END) AS day
      FROM entries CROSS JOIN bounds
    ), clipped AS (
      SELECT pieces.*, greatest("startsAt", edges[day]) AS "startedAt", least("endsAt",edges[day+1]) AS "endedAt"
      FROM pieces CROSS JOIN bounds OFFSET 0
    ), work AS (
      SELECT clipped.*, date_part('epoch',"endedAt"-"startedAt")::int AS seconds
      FROM clipped WHERE "startedAt"<"endedAt" OFFSET 0
    )`;
}

export function dailySeries(owner: boolean, across: boolean) {
  return sql`
    daily AS (
      SELECT "workspaceId","projectId", day, sum(seconds) AS seconds
        ${
          !owner
            ? empty
            : sql`, coalesce(sum(seconds) FILTER (WHERE billable IS TRUE), 0) AS yes,
          coalesce(sum(seconds) FILTER (WHERE billable IS FALSE), 0) AS no`
        }
      FROM work GROUP BY "workspaceId","projectId", day
    ), series AS (
      SELECT "workspaceId","projectId", sum(seconds) AS total,
        json_agg(ARRAY[day, seconds ${!owner ? empty : sql`, yes, no`}] ORDER BY day) AS pieces
      FROM daily GROUP BY "workspaceId","projectId"
    )
    SELECT ${projectObject(sql`p`, true)} ${across ? sql`|| jsonb_build_object('workspace',jsonb_build_object('id',a.id,'name',a.name))` : empty} AS project, pieces
    FROM series JOIN "Project" p ON p."workspaceId" = series."workspaceId" AND p.id = "projectId"
    ${across ? sql`JOIN memberships a ON a.id=series."workspaceId" AND a.owner` : empty}
    ORDER BY total DESC, p.name COLLATE "C", p.id`;
}

function dailySql(
  workspaceId: string,
  member: string | null,
  projectId: string | undefined,
  edges: number[],
) {
  const start = sql`to_timestamp(${edges[0]}::double precision)`;
  const end = sql`to_timestamp(${edges.at(-1)}::double precision)`;
  const source = sql`
      SELECT e."workspaceId",e."projectId", e."startsAt", e."endsAt" ${member ? empty : sql`, e.billable`}
      FROM "TimeEntry" e
      ${
        member
          ? sql`LEFT JOIN (${visibleSessionIds(workspaceId, member)}) visible
        ON visible.id = e."completedSessionId"`
          : empty
      }
      WHERE ${workEntryScope(workspaceId, member, projectId)}
        AND e."startsAt" < ${end} AND e."endsAt" > ${start}
        ${member ? sql`AND (e."completedSessionId" IS NULL OR visible.id IS NOT NULL)` : empty}`;
  return sql`WITH ${splitWork(source, edges)}, ${dailySeries(!member, false)}`;
}

function emptyDay(date: string, owner: boolean): Day {
  return owner
    ? { date, seconds: 0, billableSeconds: 0, nonBillableSeconds: 0, undecidedSeconds: 0 }
    : { date, seconds: 0 };
}

function add(target: Day, [, seconds, billable, nonBillable]: Piece) {
  target.seconds += seconds;
  if (billable !== undefined && nonBillable !== undefined) {
    target.billableSeconds! += billable;
    target.nonBillableSeconds! += nonBillable;
    target.undecidedSeconds! += seconds - billable - nonBillable;
  }
}

export function dailyReport<T extends Omit<Project, "days">>(
  dates: string[],
  rows: DailyRow<T>[],
  owner: boolean,
) {
  const totals = dates.map((date) => emptyDay(date, owner));
  const rest = totals.map((day) => ({ ...day }));
  const projects: (T & { days: Day[] })[] = [];
  for (const { pieces, project } of rows) {
    const days: Day[] = [];
    const include = projects.length < DAILY_WORK_MAX_PROJECTS;
    for (const piece of pieces) {
      const index = piece[0] - 1;
      const total = totals[index]!;
      if (include) {
        const day = emptyDay(total.date, owner);
        add(day, piece);
        days.push(day);
      } else add(rest[index]!, piece);
      add(total, piece);
    }
    if (include) projects.push({ ...project, days });
  }
  return { totals, projects, otherProjects: rest.filter((day) => day.seconds > 0) };
}

export function getDailyWork(
  principal: Principal,
  requestedId: string,
  query: DailyWorkQuery,
): Promise<DailyWork> {
  return workRead(principal, requestedId, async (db, { workspaceId, userId, owner, now, zone }) => {
    const localDates = calendarDates(query, DAILY_WORK_MAX_DAYS);
    const { range, dates, edges } = dailyCalendar(calendarRange(now, zone, query), localDates);
    const rows = await db.$queryRaw<DailyRow[]>(
      dailySql(workspaceId, owner ? null : userId, query.projectId, edges),
    );
    return { ...range, ...dailyReport(dates, rows, owner) };
  });
}
