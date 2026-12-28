import "server-only";
import {
  MAX_INVOICE_EXPORT_ROWS,
  type ExportWorkspaceInvoicesInput,
  type SearchWorkspaceInvoicesInput,
  type WorkspaceInvoices,
  type ProjectCurrency,
} from "@devws/contracts";
import { projectCurrencyMinorUnitDigits } from "@devws/contracts/project-values";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { calendarRange, localCalendar } from "@/lib/calendar-range";
import { getDb } from "@/lib/db";
import { type CursorKey, cursorFor, foldCase, readCursor } from "@/lib/search";
import type { Principal } from "@/modules/workspaces/authorization";
import { requireWorkspaceOwner } from "@/modules/workspaces/team-owner";
import { type Balance, invoiceBalances, listItem } from "./balances";
import { invoiceClock } from "./clock";

const { sql, empty } = Prisma;
const effective = sql`coalesce("finalizedAt","createdAt")`;

function afterKey(due: boolean, key?: CursorKey) {
  if (!key) return empty;
  const id = sql`${key.id}::uuid`;
  if (!due) return sql`AND (${effective},id) < (${key.instant},${id})`;
  if (key.flag) return sql`AND "dueDate" IS NULL AND id > ${id}`;
  return sql`AND ("dueDate" IS NULL OR ("dueDate",id) > (${key.instant}::date,${id}))`;
}

function textFilter(text?: string) {
  if (!text) return empty;
  const needle = foldCase(sql`${text}`);
  // A name fragment such as "in" must not match the prefix of every number.
  const number = /^inv-\d+$/i.test(text)
    ? sql`starts_with(number::text, ${text.slice(4)})`
    : sql`strpos(number::text, ${text}) > 0`;
  return sql`AND (strpos(${foldCase(sql`"clientName"`)},${needle}) > 0
    OR strpos(${foldCase(sql`"projectName"`)},${needle}) > 0
    OR ${number})`;
}

type Total = {
  currency: ProjectCurrency;
  openCount: number;
  openSum: Prisma.Decimal;
  lateCount: number;
  lateSum: Prisma.Decimal;
  draftCount: number;
  draftSum: Prisma.Decimal;
};

async function allTimeTotals(db: Prisma.TransactionClient, balances: Prisma.Sql) {
  const totals = await db.$queryRaw<Total[]>`${balances}
    SELECT currency,
      count(*) FILTER (WHERE state IN ('unpaid','partially_paid'))::int AS "openCount",
      coalesce(sum(remaining) FILTER (WHERE state IN ('unpaid','partially_paid')),0) AS "openSum",
      count(*) FILTER (WHERE overdue)::int AS "lateCount",
      coalesce(sum(remaining) FILTER (WHERE overdue),0) AS "lateSum",
      count(*) FILTER (WHERE state = 'draft')::int AS "draftCount",
      coalesce(sum(total) FILTER (WHERE state = 'draft'),0) AS "draftSum"
    FROM balances GROUP BY currency ORDER BY currency::text`;
  return totals.map((row) => {
    const digits = projectCurrencyMinorUnitDigits(row.currency);
    const total = (count: number, value: Prisma.Decimal) => ({
      count,
      amount: value.toFixed(digits),
    });
    return {
      currency: row.currency,
      outstanding: total(row.openCount, row.openSum),
      overdue: total(row.lateCount, row.lateSum),
      drafts: total(row.draftCount, row.draftSum),
    };
  });
}

async function readInvoices(
  principal: Principal,
  requestedId: string,
  query: SearchWorkspaceInvoicesInput,
  mode: "page" | "csv",
) {
  if (principal.authMethod !== "session") throw new ApiError("UNAUTHENTICATED");
  return getDb().$transaction(
    async (db) => {
      await db.$executeRaw`SET TRANSACTION READ ONLY`;
      const { workspaceId, userId } = await requireWorkspaceOwner(db, principal, requestedId);
      const [session] = await db.$queryRaw<{ id: string }[]>`
        SELECT id FROM "Session" WHERE id = ${principal.sessionId}::uuid
          AND "userId" = ${userId}::uuid AND "expiresAt" > transaction_timestamp()`;
      if (!session) throw new ApiError("UNAUTHENTICATED");
      const { now, timezone } = await invoiceClock(db, userId, "read");
      const { local, timeZoneFallback } = localCalendar(now, timezone);
      const range = query.from ? calendarRange(now, timezone, query) : null;
      const dates = {
        timeZone: local.timeZoneId,
        timeZoneFallback,
        from: range?.from ?? null,
        to: range?.to ?? null,
      };
      const { cursor, ...filters } = query;
      const scope = JSON.stringify(["invoices", workspaceId, userId, dates, filters]);
      const key = mode === "page" && cursor ? readCursor(scope, cursor) : undefined;
      const { clientId, projectId, currency, overdue, state, sort } = filters;
      const limit = mode === "csv" ? MAX_INVOICE_EXPORT_ROWS : (filters.limit ?? 50);
      const due = sort === "due";
      const balances = invoiceBalances(
        workspaceId,
        local.toPlainDate().toString(),
        sql`
      ${clientId ? sql`AND i."clientId"=${clientId}::uuid` : empty}
      ${projectId ? sql`AND i."projectId"=${projectId}::uuid` : empty}
      ${currency ? sql`AND i.currency=${currency}::"ProjectCurrency"` : empty}`,
      );
      const rows = await db.$queryRaw<Balance[]>`${balances}
      SELECT * FROM balances WHERE true
        ${state ? sql`AND state=${state}` : empty}
        ${overdue ? sql`AND overdue` : empty}
        ${range ? sql`AND ${effective} >= to_timestamp(${range.start.getTime() / 1000}::double precision) AND ${effective} < to_timestamp(${range.end.getTime() / 1000}::double precision)` : empty}
        ${textFilter(query.text)}
        ${afterKey(due, key)}
      ORDER BY ${due ? sql`"dueDate" ASC NULLS LAST, id ASC` : sql`${effective} DESC,id DESC`}
      LIMIT ${limit + 1}`;
      const totals =
        mode === "page" && !key ? { allTimeTotals: await allTimeTotals(db, balances) } : {};
      return { rows, dates, totals, due, scope, limit };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

export async function searchWorkspaceInvoices(
  principal: Principal,
  requestedId: string,
  query: SearchWorkspaceInvoicesInput,
): Promise<WorkspaceInvoices> {
  const { rows, dates, totals, due, scope, limit } = await readInvoices(
    principal,
    requestedId,
    query,
    "page",
  );
  const last = rows[limit - 1];
  // The shared cursor flag distinguishes an absent due date from the epoch.
  const boundary = last && (due ? last.dueDate : (last.finalizedAt ?? last.createdAt));
  return {
    ...dates,
    items: rows.slice(0, limit).map(listItem),
    nextCursor:
      last && rows.length > limit
        ? cursorFor(scope, {
            instant: boundary ?? new Date(0),
            id: last.id,
            flag: boundary === null,
          })
        : null,
    ...totals,
  };
}

export async function invoicesForExport(
  principal: Principal,
  requestedId: string,
  filters: ExportWorkspaceInvoicesInput,
) {
  const { rows, dates, limit } = await readInvoices(principal, requestedId, filters, "csv");
  if (rows.length > limit) throw new ApiError("INVOICE_EXPORT_LIMIT");
  return { ...dates, items: rows.map(listItem) };
}
