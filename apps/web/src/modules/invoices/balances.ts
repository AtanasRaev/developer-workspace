import "server-only";
import type { InvoicePaymentSummary } from "@devws/contracts";
import { projectCurrencyMinorUnitDigits } from "@devws/contracts/project-values";
import { type Invoice, Prisma } from "@/generated/prisma/client";
import { localCalendar } from "@/lib/calendar-range";
import { invoiceClock } from "./clock";

const { sql, empty } = Prisma;
export type Balance = Invoice & {
  net: Prisma.Decimal;
  remaining: Prisma.Decimal;
  state: InvoicePaymentSummary["status"] | "draft";
  overdue: boolean;
};

// All three reads use the same payment set, balance, state and local day.
export function invoiceBalances(
  workspaceId: string,
  today: string,
  filter = empty,
  ids?: string[],
) {
  const keys = ids && Prisma.join(ids.map((id) => sql`${id}::uuid`));
  return sql`WITH paid AS (
    SELECT p."invoiceId", sum(p.amount) AS net FROM "InvoicePayment" p
    WHERE p."workspaceId" = ${workspaceId}::uuid
      ${keys ? sql`AND p."invoiceId" IN (${keys})` : empty}
      AND NOT EXISTS (
        SELECT FROM "InvoicePaymentReversal" r
        WHERE r."workspaceId" = p."workspaceId" AND r."invoiceId" = p."invoiceId"
          AND r."paymentId" = p.id
      )
    GROUP BY p."invoiceId"
  ), amounts AS (
    SELECT i.*, coalesce(paid.net,0) AS net, i.total - coalesce(paid.net,0) AS remaining
    FROM "Invoice" i LEFT JOIN paid ON i.id = paid."invoiceId"
    WHERE i."workspaceId" = ${workspaceId}::uuid
      ${keys ? sql`AND i.id IN (${keys})` : empty}
      ${filter}
  ), balances AS (
    SELECT amounts.*,
      CASE WHEN "finalizedAt" IS NULL THEN 'draft'
           WHEN remaining = 0 THEN 'paid'
           WHEN net = 0 THEN 'unpaid'
           ELSE 'partially_paid' END AS state,
      ("finalizedAt" IS NOT NULL AND remaining > 0 AND "dueDate" IS NOT NULL
        AND "dueDate" < ${today}::date) AS overdue
    FROM amounts
  )`;
}

export async function readBalances(
  db: Prisma.TransactionClient,
  workspaceId: string,
  userId: string,
  ids: string[],
) {
  const result = new Map<string, Balance>();
  if (!ids.length) return result;
  const { now, timezone } = await invoiceClock(db, userId, "read");
  const today = localCalendar(now, timezone).local.toPlainDate().toString();
  const rows = await db.$queryRaw<
    Balance[]
  >`${invoiceBalances(workspaceId, today, empty, ids)} SELECT * FROM balances`;
  for (const row of rows) result.set(row.id, row);
  return result;
}

export function invoiceFields(row: Invoice) {
  return {
    id: row.id,
    projectId: row.projectId,
    projectName: row.projectName,
    clientId: row.clientId,
    clientName: row.clientName,
    currency: row.currency,
    number: row.number?.toString() ?? null,
    createdAt: row.createdAt.toISOString(),
    finalizedAt: row.finalizedAt?.toISOString() ?? null,
    dueDate: row.dueDate?.toISOString().slice(0, 10) ?? null,
    total: row.total.toFixed(projectCurrencyMinorUnitDigits(row.currency)),
  };
}

export function paymentBalance(row: Balance) {
  if (row.state === "draft") return null;
  const digits = projectCurrencyMinorUnitDigits(row.currency);
  return {
    netPaid: row.net.toFixed(digits),
    outstanding: row.remaining.toFixed(digits),
    status: row.state,
    overdue: row.overdue,
  };
}

export function listItem(row: Balance) {
  return { ...invoiceFields(row), payments: paymentBalance(row) };
}
