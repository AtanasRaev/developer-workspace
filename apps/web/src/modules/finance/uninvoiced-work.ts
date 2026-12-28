import "server-only";
import type { ProjectCurrency, UninvoicedWork, UninvoicedWorkQuery } from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { calendarRange, localCalendar } from "@/lib/calendar-range";
import { invoiceClock } from "@/modules/invoices/clock";
import { priceStatus, unclaimedBillable } from "@/modules/invoices/eligibility";
import {
  MAX_SAVED_ENTRY_RANGE_DAYS,
  savedEntryUtcInterval,
} from "@/modules/time-tracking/saved-entry-range";
import type { Principal } from "@/modules/workspaces/authorization";
import { ownerRead } from "./owner-read";
import { groupByProject, reportProjects } from "./report-projects";
import { roundEarnings } from "./summary-totals";

const { sql, empty } = Prisma;
type Row = {
  projectId: string;
  status: "ready" | "draft" | "noRate" | "mixedCurrency";
  currency: ProjectCurrency | null;
  seconds: bigint;
  units: string | null;
  count: number;
};

function workSql(
  workspaceId: string,
  { projectId, clientId }: UninvoicedWorkQuery,
  range: ReturnType<typeof calendarRange> | null,
) {
  const ws = sql`${workspaceId}::uuid`;
  const filter = (id: Prisma.Sql) => sql`
    ${projectId ? sql`AND ${id}=${projectId}::uuid` : empty}
    ${clientId ? sql`AND ${id} IN (SELECT id FROM "Project" WHERE "workspaceId"=${ws} AND "clientId"=${clientId}::uuid)` : empty}`;
  const start = range ? sql`to_timestamp(${+range.start / 1000}::double precision)` : empty;
  const end = range ? sql`to_timestamp(${+range.end / 1000}::double precision)` : empty;
  const overlap = (a: Prisma.Sql) =>
    range ? sql`AND ${a}."startsAt"<${end} AND ${a}."endsAt">${start}` : empty;
  const seconds = (a: Prisma.Sql) =>
    range
      ? sql`greatest(0,extract(epoch FROM least(${a}."endsAt",${end})-greatest(${a}."startsAt",${start})))::bigint`
      : sql`extract(epoch FROM ${a}."endsAt"-${a}."startsAt")::bigint`;
  // The saved duration of each segment advances the offset from the line start.
  // Keep the all-time line amount exact by converting it to the same numerator.
  const draftUnits = range
    ? sql`CASE WHEN jsonb_array_length(l."rateBreakdown")=1
    THEN (l."rateBreakdown"->0->>'hourlyRate')::numeric*${seconds(sql`l`)}
    WHEN l."startsAt">=${start} AND l."endsAt"<=${end}
    THEN (SELECT sum((part->>'hourlyRate')::numeric*(part->>'billableSeconds')::bigint)
      FROM jsonb_array_elements(l."rateBreakdown") part)
    ELSE (SELECT sum(rate*greatest(0,least(stop,extract(epoch FROM ${end}-l."startsAt"))
      - greatest(stop-duration,extract(epoch FROM ${start}-l."startsAt"))))
      FROM (SELECT (part->>'hourlyRate')::numeric AS rate,(part->>'billableSeconds')::bigint AS duration,
        sum((part->>'billableSeconds')::bigint) OVER (ORDER BY n) AS stop
        FROM jsonb_array_elements(l."rateBreakdown") WITH ORDINALITY AS parts(part,n)) segments)
    END`
    : sql`l.amount*3600`;
  return sql`
    WITH entries AS (
      SELECT e."projectId", ${priceStatus} AS status,min(s.currency::text) AS code,
             ${seconds(sql`e`)} AS seconds,sum(s."rateAmount"*${seconds(sql`s`)}) AS value
      FROM "TimeEntry" e LEFT JOIN "TimeEntryPriceSegment" s
        ON s."workspaceId"=${ws} AND s."entryId"=e.id
      WHERE e."workspaceId"=${ws} AND ${unclaimedBillable}
        ${filter(sql`e."projectId"`)} ${overlap(sql`e`)}
      GROUP BY e.id
    )
    SELECT "projectId",status,CASE WHEN status='ready' THEN code END AS currency,
           sum(seconds)::bigint AS seconds,trunc(sum(value) FILTER (WHERE status='ready')*10000)::text AS units,count(*)::int AS count
    FROM entries GROUP BY 1,2,3
    UNION ALL
    SELECT i."projectId",'draft',i.currency::text,sum(${range ? seconds(sql`l`) : sql`l."durationSeconds"`})::bigint,
           trunc(sum(${draftUnits})*10000)::text,count(DISTINCT i.id)::int
    FROM "Invoice" i JOIN "InvoiceLine" l ON l."workspaceId"=${ws} AND l."invoiceId"=i.id
    WHERE i."workspaceId"=${ws} AND i.number IS NULL ${filter(sql`i."projectId"`)} ${overlap(sql`l`)}
    GROUP BY i."projectId",i.currency ORDER BY currency`;
}

export function getUninvoicedWork(
  principal: Principal,
  id: string,
  query: UninvoicedWorkQuery,
): Promise<UninvoicedWork> {
  return ownerRead(principal, id, async (db, workspaceId, userId) => {
    const { start, end } = query;
    if (start && end) {
      const { days } = savedEntryUtcInterval({ start, end });
      if (days <= 0 || days > MAX_SAVED_ENTRY_RANGE_DAYS)
        throw new ApiError("VALIDATION_ERROR", {
          details: [{ path: ["end"], code: days <= 0 ? "reversed_range" : "range_too_long" }],
        });
    }
    const { now, timezone } = await invoiceClock(db, userId, "read");
    const { local, timeZoneFallback } = localCalendar(now, timezone);
    const range = start && end ? calendarRange(now, timezone, { from: start, to: end }) : null;
    const dates = {
      start: start ?? null,
      end: end ?? null,
      timeZone: local.timeZoneId,
      timeZoneFallback,
    };
    if (range && +range.start === +range.end) return { ...dates, projects: [] };
    const rows = await db.$queryRaw<Row[]>(workSql(workspaceId, query, range));
    const groups = groupByProject(rows);
    const projects = await reportProjects(db, workspaceId, { id: { in: [...groups.keys()] } });
    return {
      ...dates,
      projects: projects.map(({ project }) => {
        const blocked = {
          noRate: { seconds: 0, entries: 0 },
          mixedCurrency: { seconds: 0, entries: 0 },
        };
        const currencies: UninvoicedWork["projects"][number]["currencies"] = [];
        for (const { status, currency, seconds, units, count } of groups.get(project.projectId)!) {
          if (status === "noRate" || status === "mixedCurrency") {
            blocked[status] = { seconds: Number(seconds), entries: count };
            continue;
          }
          const code = currency!;
          let item = currencies.at(-1);
          if (!item || item.currency !== code) {
            const zero = { seconds: 0, amount: roundEarnings("0", code) };
            item = { currency: code, ready: zero, draft: { ...zero, invoices: 0 } };
            currencies.push(item);
          }
          const total = { seconds: Number(seconds), amount: roundEarnings(units!, code) };
          if (status === "draft") item.draft = { ...total, invoices: count };
          else item.ready = total;
        }
        return { ...project, blocked, currencies };
      }),
    };
  });
}
