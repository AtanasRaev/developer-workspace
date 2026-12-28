import "server-only";
import type { FinanceHistory, FinanceHistoryQuery, ProjectCurrency } from "@devws/contracts";
import { projectCurrencyMinorUnitDigits } from "@devws/contracts/project-values";
import { Temporal } from "@js-temporal/polyfill";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { calendarRange, dayBounds } from "@/lib/calendar-range";
import { invoiceClock } from "@/modules/invoices/clock";
import type { Principal } from "@/modules/workspaces/authorization";
import { ownerRead } from "./owner-read";
import { clientBasis, savedPrices } from "./saved-prices";
import { roundEarnings } from "./summary-totals";

const { sql, empty } = Prisma;
type Period = FinanceHistory["periods"][number];
type Row = {
  period: number | null;
  currency: ProjectCurrency | null;
  seconds: bigint;
  units: string;
  invoiced: Prisma.Decimal;
  received: Prisma.Decimal;
};

function periodsFor({ from, to, interval }: FinanceHistoryQuery) {
  const first = Temporal.PlainDate.from(from);
  const last = Temporal.PlainDate.from(to);
  const days = first.until(last).days + 1;
  if (days <= 0 || days > (interval === "day" ? 92 : 366))
    throw new ApiError("VALIDATION_ERROR", {
      details: [{ path: ["to"], code: days <= 0 ? "reversed_range" : "range_too_long" }],
    });
  const periods: Period[] = [];
  let start = first;
  while (Temporal.PlainDate.compare(start, last) <= 0) {
    const extra =
      interval === "week"
        ? 7 - start.dayOfWeek
        : interval === "month"
          ? start.daysInMonth - start.day
          : 0;
    const end = start.add({ days: Math.min(extra, start.until(last).days) });
    periods.push({ from: start.toString(), to: end.toString(), noRateSeconds: 0 });
    start = end.add({ days: 1 });
  }
  return periods;
}

function historySql(
  workspaceId: string,
  { clientId, projectId, from, to }: FinanceHistoryQuery,
  periods: Period[],
  range: ReturnType<typeof calendarRange>,
) {
  const ws = sql`${workspaceId}::uuid`;
  const start = sql`to_timestamp(${+range.start / 1000}::double precision)`;
  const end = sql`to_timestamp(${+range.end / 1000}::double precision)`;
  const instants = periods.map((p) => +dayBounds(p.from, range.timeZone).start / 1000);
  instants.push(+range.end / 1000);
  const project = projectId ? sql`AND "projectId"=${projectId}::uuid` : empty;
  // Split only at the local midnights between output periods. Each span
  // visits only the buckets that it intersects, even for long entries.
  return sql`
    WITH bounds AS (
      SELECT ARRAY(SELECT to_timestamp(t) FROM unnest(${instants}::double precision[]) t) AS edges,
             ${periods.map((p) => p.from)}::date[] AS dates
    ), work AS NOT MATERIALIZED (
      SELECT id,"projectId",greatest("startsAt",${start}) AS "startsAt",least("endsAt",${end}) AS "endsAt"
      FROM "TimeEntry"
      WHERE "workspaceId"=${ws} AND billable IS TRUE AND "startsAt"<${end} AND "endsAt">${start}
      ${project}
      ${clientId ? sql`AND "projectId" IN (SELECT id FROM "Project" WHERE "workspaceId"=${ws} AND "clientId"=${clientId}::uuid)` : empty}
    ), spans AS (
      SELECT "startsAt","endsAt",null::"ProjectCurrency" AS currency,0 AS rate FROM work
      UNION ALL
      SELECT "startsAt","endsAt",currency,"rateAmount" FROM (${savedPrices(workspaceId)}) priced
    ), pieces AS (
      SELECT spans.*,generate_series(width_bucket("startsAt",edges),
             width_bucket("endsAt"-interval '1 microsecond',edges)) AS period
      FROM spans CROSS JOIN bounds
    ), work_totals AS (
      SELECT period,currency,sum(seconds) AS seconds,sum(seconds*rate) AS value
      FROM (SELECT period,currency,rate,extract(epoch FROM
        least("endsAt",edges[period+1])-greatest("startsAt",edges[period]))::bigint AS seconds
        FROM pieces CROSS JOIN bounds) clipped
      WHERE seconds>0 GROUP BY 1,2
    ), invoices AS (
      SELECT id,"finalizedAt",currency,total FROM "Invoice"
      WHERE "workspaceId"=${ws} AND "finalizedAt" IS NOT NULL ${project}
      ${clientId ? sql`AND "clientId"=${clientId}::uuid` : empty}
    ), payments AS (
      SELECT p.id,p."invoiceId",p."paymentDate",p.amount,i.currency
      FROM "InvoicePayment" p JOIN invoices i ON i.id=p."invoiceId"
      WHERE p."workspaceId"=${ws}
    ), figures AS (
      SELECT period,currency,seconds,value,0 AS invoiced,0 AS received FROM work_totals
      UNION ALL
      SELECT width_bucket("finalizedAt",edges),currency,0,0,total,0
      FROM invoices CROSS JOIN bounds WHERE "finalizedAt">=${start} AND "finalizedAt"<${end}
      UNION ALL
      SELECT width_bucket("paymentDate",dates),currency,0,0,0,amount
      FROM payments CROSS JOIN bounds WHERE "paymentDate" BETWEEN ${from}::date AND ${to}::date
      UNION ALL
      SELECT width_bucket(r."recordedAt",edges),currency,0,0,0,-amount
      FROM payments p JOIN "InvoicePaymentReversal" r
      ON r."workspaceId"=${ws} AND r."invoiceId"=p."invoiceId" AND r."paymentId"=p.id
      CROSS JOIN bounds WHERE r."recordedAt">=${start} AND r."recordedAt"<${end}
    )
    SELECT period,currency,sum(seconds)::bigint AS seconds,trunc(sum(value)*10000)::text AS units,
      sum(invoiced) AS invoiced,sum(received) AS received
    FROM figures GROUP BY currency,ROLLUP(period) ORDER BY currency::text`;
}

export function getFinanceHistory(
  principal: Principal,
  id: string,
  query: FinanceHistoryQuery,
): Promise<FinanceHistory> {
  return ownerRead(principal, id, async (db, workspaceId, userId) => {
    const periods = periodsFor(query);
    const { now, timezone } = await invoiceClock(db, userId, "read");
    const range = calendarRange(now, timezone, query);
    const rows = await db.$queryRaw<Row[]>(historySql(workspaceId, query, periods, range));
    const series: FinanceHistory["series"] = [];
    for (const row of rows) {
      const { period, currency } = row;
      // Subtract every priced second, including currencies outside the filter.
      if (period) periods[period - 1]!.noRateSeconds += Number(row.seconds) * (currency ? -1 : 1);
      if (!currency || (query.currency && currency !== query.currency)) continue;
      const digits = projectCurrencyMinorUnitDigits(currency);
      let item = series.at(-1);
      if (!item || item.currency !== currency) {
        const zero = (0).toFixed(digits);
        const amounts = { estimated: zero, invoiced: zero, received: zero };
        item = { currency, periods: periods.map(() => amounts), totals: amounts };
        series.push(item);
      }
      const amounts = {
        estimated: roundEarnings(row.units, currency),
        invoiced: row.invoiced.toFixed(digits),
        received: row.received.toFixed(digits),
      };
      if (period) item.periods[period - 1] = amounts;
      else item.totals = amounts;
    }
    const { timeZone, timeZoneFallback, from, to } = range;
    return {
      from,
      to,
      interval: query.interval,
      timeZone,
      timeZoneFallback,
      clientBasis,
      periods,
      series,
    };
  });
}
