import "server-only";
import {
  MAX_TOTALS_CLIENTS,
  type ClientTotals,
  type ClientTotalsQuery,
  type ProjectCurrency,
} from "@devws/contracts";
import { projectCurrencyMinorUnitDigits } from "@devws/contracts/project-values";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { localCalendar } from "@/lib/calendar-range";
import { invoiceBalances } from "@/modules/invoices/balances";
import { invoiceClock } from "@/modules/invoices/clock";
import type { Principal } from "@/modules/workspaces/authorization";
import { ownerRead } from "./owner-read";
import { clientBasis, savedPrices } from "./saved-prices";
import { roundEarnings } from "./summary-totals";

type Row = {
  id: string | null;
  name: string | null;
  projectCount: number;
  invoiceCount: number;
  currency: ProjectCurrency | null;
  units: string;
  invoiced: Prisma.Decimal;
  received: Prisma.Decimal;
  outstanding: Prisma.Decimal;
  overdue: Prisma.Decimal;
};

const { sql, empty } = Prisma;

export function getClientTotals(
  principal: Principal,
  id: string,
  { currency }: ClientTotalsQuery,
): Promise<ClientTotals> {
  return ownerRead(principal, id, async (db, workspaceId, userId) => {
    const { now, timezone } = await invoiceClock(db, userId, "read");
    const { local, timeZoneFallback } = localCalendar(now, timezone);
    const count = await db.client.count({ where: { workspaceId }, take: MAX_TOTALS_CLIENTS + 1 });
    if (count > MAX_TOTALS_CLIENTS) throw new ApiError("CLIENT_TOTALS_LIMIT");
    const ws = sql`${workspaceId}::uuid`;
    const balances = invoiceBalances(
      workspaceId,
      local.toPlainDate().toString(),
      sql`AND i."finalizedAt" IS NOT NULL ${currency ? sql`AND i.currency=${currency}::"ProjectCurrency"` : empty}`,
    );
    const rows = await db.$queryRaw<Row[]>`${balances},
      projects AS (SELECT id,"clientId" FROM "Project" WHERE "workspaceId"=${ws}),
      directory AS (
        SELECT c.id,c.name,count(p.id)::int AS "projectCount"
        FROM "Client" c LEFT JOIN projects p ON p."clientId"=c.id
        WHERE c."workspaceId"=${ws} GROUP BY c.id
        UNION ALL
        SELECT null,null,count(*)::int FROM projects WHERE "clientId" IS NULL HAVING count(*)>0
      ), work AS (
        SELECT id,"projectId","startsAt","endsAt" FROM "TimeEntry"
        WHERE "workspaceId"=${ws} AND billable IS TRUE
      ), estimates AS (
        SELECT "clientId",currency,trunc(sum(extract(epoch FROM "endsAt"-"startsAt")*"rateAmount")*10000)::text AS units
        FROM (${savedPrices(workspaceId)}) s JOIN projects p ON p.id=s."projectId"
        ${currency ? sql`WHERE currency=${currency}::"ProjectCurrency"` : empty}
        GROUP BY 1,2
      ), invoices AS (
        SELECT "clientId",currency,count(*)::int AS "invoiceCount", sum(total) AS invoiced,
          sum(net) AS received,sum(remaining) AS outstanding,sum(remaining) FILTER (WHERE overdue) AS overdue
        FROM balances GROUP BY 1,2
      ), figures AS (
        SELECT * FROM estimates FULL JOIN invoices USING ("clientId",currency)
      )
      SELECT d.*,currency,coalesce("invoiceCount",0) AS "invoiceCount",coalesce(units,'0') AS units,
        coalesce(invoiced,0) AS invoiced,coalesce(received,0) AS received,
        coalesce(outstanding,0) AS outstanding,coalesce(overdue,0) AS overdue
      FROM directory d LEFT JOIN figures f ON d.id IS NOT DISTINCT FROM f."clientId"
      ORDER BY d.name,d.id,currency::text`;
    return {
      timeZone: local.timeZoneId,
      timeZoneFallback,
      clientBasis: { ...clientBasis, outstanding: "savedInvoice", overdue: "savedInvoice" },
      rows: rows.map((row) => {
        const { id, name, projectCount, invoiceCount, currency } = row;
        const client = id ? { id, name: name! } : null;
        const group = { client, projectCount, invoiceCount, currency };
        if (!currency) return { ...group, amounts: null };
        const digits = projectCurrencyMinorUnitDigits(currency);
        return {
          ...group,
          amounts: {
            estimated: roundEarnings(row.units, currency),
            invoiced: row.invoiced.toFixed(digits),
            received: row.received.toFixed(digits),
            outstanding: row.outstanding.toFixed(digits),
            overdue: row.overdue.toFixed(digits),
          },
        };
      }),
    };
  });
}
