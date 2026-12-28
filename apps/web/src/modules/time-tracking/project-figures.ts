import "server-only";
import type { ProjectFigures, ProjectFiguresQuery } from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { dayBounds, localCalendar } from "@/lib/calendar-range";
import { ownerRead } from "@/modules/finance/owner-read";
import { reportProjects } from "@/modules/finance/report-projects";
import { invoiceClock } from "@/modules/invoices/clock";
import type { Principal } from "@/modules/workspaces/authorization";
import { workEntryScope } from "./work-read";

type Figures = ProjectFigures["projects"][number];
type Range = ProjectFigures["ranges"]["today"];

// As in daily work, count the overlap with [start, end). Entries use whole seconds.
function secondsIn({ from, to }: Range, zone: string) {
  const { start } = dayBounds(from, zone);
  const { end } = dayBounds(to, zone);
  return Prisma.sql`coalesce(date_part('epoch', sum(
    least(e."endsAt", ${end}::timestamptz) - greatest(e."startsAt", ${start}::timestamptz)
  ) FILTER (WHERE e."startsAt" < ${end}::timestamptz AND e."endsAt" > ${start}::timestamptz)), 0)`;
}

export function getProjectFigures(
  principal: Principal,
  id: string,
  { projectId }: ProjectFiguresQuery,
): Promise<ProjectFigures> {
  return ownerRead(principal, id, async (db, workspaceId, userId) => {
    const { now, timezone } = await invoiceClock(db, userId, "read");
    const { local, timeZoneFallback } = localCalendar(now, timezone);
    const timeZone = local.timeZoneId;
    const today = local.toPlainDate();
    const monday = today.subtract({ days: today.dayOfWeek - 1 });
    const ranges = {
      today: { from: today.toString(), to: today.toString() },
      week: { from: monday.toString(), to: monday.add({ days: 6 }).toString() },
      month: {
        from: today.with({ day: 1 }).toString(),
        to: today.with({ day: today.daysInMonth }).toString(),
      },
      allTime: { from: null, to: null },
    };
    const projects = await reportProjects(
      db,
      workspaceId,
      projectId ? { id: { in: projectId } } : {},
    );
    const result: ProjectFigures = { timeZone, timeZoneFallback, ranges, projects: [] };
    if (!projects.length) return result;

    const rows = await db.$queryRaw<({ projectId: string } & Figures["trackedSeconds"])[]>`
      SELECT e."projectId",
        ${secondsIn(ranges.today, timeZone)} AS today,
        ${secondsIn(ranges.week, timeZone)} AS week,
        ${secondsIn(ranges.month, timeZone)} AS month,
        date_part('epoch', sum(e."endsAt" - e."startsAt")) AS "allTime"
      FROM "TimeEntry" e
      WHERE ${workEntryScope(workspaceId, null)}
        ${projectId ? Prisma.sql`AND e."projectId" = ANY(${projectId}::uuid[])` : Prisma.empty}
      GROUP BY e."projectId"`;
    const totals = new Map(rows.map(({ projectId, ...seconds }) => [projectId, seconds]));
    result.projects = projects.map(({ project: { projectId } }) => ({
      projectId,
      trackedSeconds: totals.get(projectId) ?? { today: 0, week: 0, month: 0, allTime: 0 },
    }));
    return result;
  });
}
