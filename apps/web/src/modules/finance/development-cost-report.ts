import "server-only";
import {
  MAX_DEVELOPMENT_COST_REPORT_PROJECTS,
  type DevelopmentCostReport,
  type SavedEntryDateRange,
} from "@devws/contracts";
import {
  type ProjectCurrency,
  projectCurrencyMinorUnitDigits,
} from "@devws/contracts/project-values";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { labelByName } from "@/lib/name-labels";
import {
  MAX_SAVED_ENTRY_RANGE_DAYS,
  savedEntryUtcInterval,
} from "@/modules/time-tracking/saved-entry-range";
import type { Principal } from "@/modules/workspaces/authorization";
import { requireWorkspaceOwner } from "@/modules/workspaces/team-owner";
import { pricedContributionsCte } from "./summary-query";
import { formatMinorUnits, parseDecimalUnits, roundEarningsMinorUnits } from "./summary-totals";

type ProjectReport = DevelopmentCostReport["projects"][number];

interface ReportRow {
  projectId: string;
  projectName: string;
  archived: boolean;
  trackedSeconds: bigint;
  unratedBillableSeconds: bigint;
  budgetCurrency: ProjectCurrency | null;
  budgetAmount: string | null;
  currency: ProjectCurrency | null;
  pricedBillableSeconds: bigint;
  rateUnitsSeconds: string;
  invoiceTotal: string;
  netPaid: string;
}

export async function getDevelopmentCostReport(
  principal: Principal,
  requestedWorkspaceId: string,
  query: SavedEntryDateRange,
): Promise<DevelopmentCostReport> {
  const rows = await getDb().$transaction(
    async (db) => {
      const { workspaceId } = await requireWorkspaceOwner(db, principal, requestedWorkspaceId);
      const { start, end, days } = savedEntryUtcInterval(query);
      if (days <= 0 || days > MAX_SAVED_ENTRY_RANGE_DAYS) {
        throw new ApiError("VALIDATION_ERROR", {
          details: [{ path: ["end"], code: days <= 0 ? "reversed_range" : "range_too_long" }],
        });
      }

      // Count distinct projects before reading price segments and payments.
      const matchingProjects = await db.$queryRaw<{ projectId: string }[]>`
        SELECT "projectId" FROM "TimeEntry"
        WHERE "workspaceId" = ${workspaceId}::uuid
          AND "startsAt" >= ${start} AND "startsAt" < ${end}
        UNION
        SELECT "projectId" FROM "Invoice"
        WHERE "workspaceId" = ${workspaceId}::uuid
          AND "finalizedAt" >= ${start} AND "finalizedAt" < ${end}
        LIMIT ${MAX_DEVELOPMENT_COST_REPORT_PROJECTS + 1}
      `;
      if (matchingProjects.length > MAX_DEVELOPMENT_COST_REPORT_PROJECTS) {
        throw new ApiError("DEVELOPMENT_COST_REPORT_LIMIT");
      }
      if (matchingProjects.length === 0) return [];

      // Each time entry supplies its full duration once. Currency totals use only priced segments.
      return db.$queryRaw<ReportRow[]>`
        WITH contributions AS (
          SELECT id, "projectId", billable, 0 AS day,
                 "startsAt" AS first_instant, "endsAt" AS after_last_instant,
                 EXTRACT(EPOCH FROM "endsAt" - "startsAt") AS seconds
          FROM "TimeEntry"
          WHERE "workspaceId" = ${workspaceId}::uuid
            AND "startsAt" >= ${start} AND "startsAt" < ${end}
        ),
        ${pricedContributionsCte(workspaceId)},
        time_totals AS (
          SELECT "projectId", SUM(seconds)::bigint AS tracked,
                 COALESCE(SUM(seconds) FILTER (WHERE billable IS TRUE), 0)::bigint AS billable
          FROM contributions GROUP BY "projectId"
        ),
        priced_totals AS (
          SELECT "projectId", currency, SUM(seconds) AS seconds,
                 trunc(SUM(seconds * rate_units)) AS rate_units_seconds
          FROM priced_contributions WHERE currency IS NOT NULL GROUP BY "projectId", currency
        ),
        priced_time AS (
          SELECT "projectId", SUM(seconds)::bigint AS seconds FROM priced_totals GROUP BY "projectId"
        ),
        selected_invoices AS (
          SELECT id, "workspaceId", "projectId", currency, total
          FROM "Invoice"
          WHERE "workspaceId" = ${workspaceId}::uuid
            AND "finalizedAt" >= ${start} AND "finalizedAt" < ${end}
        ),
        selected_payments AS (
          SELECT invoice.id, SUM(payment.amount) AS paid
          FROM selected_invoices invoice
          JOIN "InvoicePayment" payment
            ON payment."workspaceId" = invoice."workspaceId" AND payment."invoiceId" = invoice.id
          WHERE payment."paymentDate" <= ${query.end}::date
            AND NOT EXISTS (
              SELECT 1 FROM "InvoicePaymentReversal" reversal
              WHERE reversal."workspaceId" = payment."workspaceId"
                AND reversal."invoiceId" = payment."invoiceId"
                AND reversal."paymentId" = payment.id AND reversal."recordedAt" < ${end}
            )
          GROUP BY invoice.id
        ),
        invoice_totals AS (
          SELECT invoice."projectId", invoice.currency, SUM(invoice.total) AS total,
                 SUM(COALESCE(payment.paid, 0)) AS paid
          FROM selected_invoices invoice
          LEFT JOIN selected_payments payment ON payment.id = invoice.id
          GROUP BY invoice."projectId", invoice.currency
        ),
        currency_totals AS (
          SELECT "projectId", currency, priced.seconds, priced.rate_units_seconds, invoice.total, invoice.paid
          FROM priced_totals priced
          FULL JOIN invoice_totals invoice USING ("projectId", currency)
        )
        SELECT p.id AS "projectId", p.name AS "projectName",
               p."archivedAt" IS NOT NULL AS archived, p."budgetCurrency", trim_scale(p."budgetAmount")::text AS "budgetAmount",
               COALESCE(t.tracked, 0) AS "trackedSeconds",
               COALESCE(t.billable - pt.seconds, t.billable, 0) AS "unratedBillableSeconds",
               c.currency, COALESCE(c.seconds, 0)::bigint AS "pricedBillableSeconds",
               COALESCE(c.rate_units_seconds, 0)::text AS "rateUnitsSeconds",
               trim_scale(COALESCE(c.total, 0))::text AS "invoiceTotal", trim_scale(COALESCE(c.paid, 0))::text AS "netPaid"
        FROM "Project" p
        LEFT JOIN time_totals t ON t."projectId" = p.id
        LEFT JOIN priced_time pt ON pt."projectId" = p.id
        LEFT JOIN currency_totals c ON c."projectId" = p.id
        WHERE p."workspaceId" = ${workspaceId}::uuid
          AND p.id IN (${Prisma.join(matchingProjects.map(({ projectId }) => Prisma.sql`${projectId}::uuid`))})
        ORDER BY p.name, p.id, c.currency
      `;
    },
    { isolationLevel: "RepeatableRead" },
  );

  const projects = new Map<string, Omit<ProjectReport, "projectLabel" | "duplicateName">>();
  for (const row of rows) {
    let project = projects.get(row.projectId);
    if (!project) {
      project = {
        projectId: row.projectId,
        projectName: row.projectName,
        archived: row.archived,
        trackedSeconds: Number(row.trackedSeconds),
        unratedBillableSeconds: Number(row.unratedBillableSeconds),
        currencies: [],
      };
      projects.set(row.projectId, project);
    }
    const { currency } = row;
    if (!currency) continue;
    const digits = projectCurrencyMinorUnitDigits(currency);
    const billable = roundEarningsMinorUnits(BigInt(row.rateUnitsSeconds), currency);
    const invoiced = parseDecimalUnits(row.invoiceTotal, digits);
    const paid = parseDecimalUnits(row.netPaid, digits);
    const budgetUnits =
      row.budgetCurrency === currency && row.budgetAmount
        ? parseDecimalUnits(row.budgetAmount, digits)
        : 0n;
    const usage = budgetUnits > 0n ? (billable * 10_000n + budgetUnits / 2n) / budgetUnits : 0n;
    project.currencies.push({
      currency,
      pricedBillableSeconds: Number(row.pricedBillableSeconds),
      billableAmount: formatMinorUnits(billable, currency),
      finalizedInvoiceTotal: formatMinorUnits(invoiced, currency),
      netPaid: formatMinorUnits(paid, currency),
      outstanding: formatMinorUnits(invoiced - paid, currency),
      budget:
        budgetUnits > 0n
          ? {
              amount: formatMinorUnits(budgetUnits, currency),
              usagePercent: `${usage / 100n}.${(usage % 100n).toString().padStart(2, "0")}`,
            }
          : null,
    });
  }
  const labeledProjects = labelByName(
    [...projects.values()].map((project) => ({
      id: project.projectId,
      name: project.projectName,
      project,
    })),
  );
  return {
    ...query,
    projects: labeledProjects.map(({ project, label }) => ({
      ...project,
      projectLabel: label,
      duplicateName: label !== project.projectName,
    })),
  };
}
