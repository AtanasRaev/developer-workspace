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
import { calendarRange, dayBounds } from "@/lib/calendar-range";
import type { Principal } from "@/modules/workspaces/authorization";
import { visibleSessionIds, workEntryScope, workRead } from "./work-read";

const { sql, empty } = Prisma;
type Day = DailyWork["totals"][number];
type Project = DailyWork["projects"][number];
type Piece = [day: number, seconds: number, billable?: number, nonBillable?: number];
type Row = { project: Omit<Project, "days">; pieces: Piece[] };

function dailySql(
  workspaceId: string,
  member: string | null,
  projectId: string | undefined,
  edges: number[],
) {
  const start = sql`to_timestamp(${edges[0]}::double precision)`;
  const end = sql`to_timestamp(${edges.at(-1)}::double precision)`;
  // Entries have whole seconds. The last second belongs to the last day we need.
  // OFFSET 0 keeps PostgreSQL from repeating the bucket and duration calculations.
  return sql`
    WITH bounds AS (
      SELECT ARRAY(SELECT to_timestamp(t) FROM unnest(${edges}::double precision[]) t) AS edges
    ), entries AS (
      SELECT e."projectId", e."startsAt", e."endsAt", ${member ? empty : sql`e.billable,`}
        width_bucket(greatest(e."startsAt", ${start}), edges) AS first_day
      FROM "TimeEntry" e CROSS JOIN bounds
      ${
        member
          ? sql`LEFT JOIN (${visibleSessionIds(workspaceId, member)}) visible
        ON visible.id = e."completedSessionId"`
          : empty
      }
      WHERE ${workEntryScope(workspaceId, member, projectId)}
        AND e."startsAt" < ${end} AND e."endsAt" > ${start}
        ${member ? sql`AND (e."completedSessionId" IS NULL OR visible.id IS NOT NULL)` : empty}
      OFFSET 0
    ), pieces AS (
      SELECT entries.*, generate_series(first_day, CASE WHEN "endsAt" <= edges[first_day+1]
        THEN first_day ELSE width_bucket(least("endsAt", ${end}) - interval '1 second', edges) END) AS day
      FROM entries CROSS JOIN bounds
    ), clipped AS (
      SELECT "projectId", day, ${member ? empty : sql`billable,`}
        date_part('epoch', least("endsAt", edges[day+1]) - greatest("startsAt", edges[day]))::int AS seconds
      FROM pieces CROSS JOIN bounds OFFSET 0
    ), daily AS (
      SELECT "projectId", day, sum(seconds) AS seconds
        ${
          member
            ? empty
            : sql`, coalesce(sum(seconds) FILTER (WHERE billable IS TRUE), 0) AS yes,
          coalesce(sum(seconds) FILTER (WHERE billable IS FALSE), 0) AS no`
        }
      FROM clipped WHERE seconds > 0 GROUP BY "projectId", day
    ), series AS (
      SELECT "projectId", sum(seconds) AS total,
        json_agg(ARRAY[day, seconds ${member ? empty : sql`, yes, no`}] ORDER BY day) AS pieces
      FROM daily GROUP BY "projectId"
    )
    SELECT ${projectObject(sql`p`, true)} AS project, pieces
    FROM series JOIN "Project" p ON p."workspaceId" = ${workspaceId}::uuid AND p.id = "projectId"
    ORDER BY total DESC, p.name COLLATE "C", p.id`;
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

export function getDailyWork(
  principal: Principal,
  requestedId: string,
  query: DailyWorkQuery,
): Promise<DailyWork> {
  return workRead(principal, requestedId, async (db, { workspaceId, userId, owner, now, zone }) => {
    const first = Temporal.PlainDate.from(query.from);
    const length = first.until(query.to).days + 1;
    if (length <= 0 || length > DAILY_WORK_MAX_DAYS)
      throw new ApiError("VALIDATION_ERROR", {
        details: [{ path: ["to"], code: length <= 0 ? "reversed_range" : "range_too_long" }],
      });
    const { start, end, ...range } = calendarRange(now, zone, query);
    const totals = Array.from({ length }, (_, i) =>
      emptyDay(first.add({ days: i }).toString(), owner),
    );
    const rest = totals.map((day) => ({ ...day }));
    const edges = totals.map(
      ({ date }, i) => +(i === 0 ? start : dayBounds(date, range.timeZone).start) / 1000,
    );
    edges.push(+end / 1000);
    const rows = await db.$queryRaw<Row[]>(
      dailySql(workspaceId, owner ? null : userId, query.projectId, edges),
    );
    const projects: Project[] = [];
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
    return { ...range, totals, projects, otherProjects: rest.filter((day) => day.seconds > 0) };
  });
}
