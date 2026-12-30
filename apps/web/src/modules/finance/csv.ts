import "server-only";
import type { DevelopmentCostReport, WorkspaceInvoices } from "@devws/contracts";
import { ApiError } from "@/lib/api/errors";
import { csvTextCell } from "@/lib/csv";

function csvBody(lines: string[]) {
  return lines.join("\r\n") + "\r\n";
}

function download(
  filename: string,
  body: string,
  timeZone: string,
  fallback: boolean,
  start: string | null,
  end: string | null,
) {
  return new Response(body, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${filename}"`,
      "x-time-zone": timeZone,
      "x-time-zone-fallback": String(fallback),
      ...(start && end ? { "x-range-start": start, "x-range-end": end } : {}),
    },
  });
}

export function costReportCsv(report: DevelopmentCostReport) {
  const { start, end, timeZone, timeZoneFallback, projects } = report;
  const lines = [
    [
      "Project",
      "Project ID",
      "Currency",
      "Tracked (seconds)",
      "Billable (seconds)",
      "Unrated billable (seconds)",
      "Billable amount",
      "Finalized invoice total",
      "Net paid",
      "Outstanding",
      "Budget",
      "Usage (%)",
    ]
      .map(csvTextCell)
      .join(","),
  ];
  for (const project of projects) {
    const currencies = project.currencies.length ? project.currencies : [null];
    for (const [index, row] of currencies.entries()) {
      lines.push(
        [
          csvTextCell(project.projectName),
          csvTextCell(project.projectId),
          csvTextCell(row?.currency ?? ""),
          index === 0 ? project.trackedSeconds : "",
          row?.pricedBillableSeconds ?? 0,
          index === 0 ? project.unratedBillableSeconds : "",
          row?.billableAmount,
          row?.finalizedInvoiceTotal,
          row?.netPaid,
          row?.outstanding,
          row?.budget?.amount,
          row?.budget?.usagePercent,
        ].join(","),
      );
    }
  }
  const filename = `development-cost-report-${start}-to-${end}${timeZone ? "-local" : ""}.csv`;
  return download(
    filename,
    csvBody(lines),
    timeZone ?? "UTC",
    timeZoneFallback ?? false,
    start,
    end,
  );
}

export function invoiceCsv(result: Omit<WorkspaceInvoices, "nextCursor" | "allTimeTotals">) {
  const lines = [
    [
      "Number",
      "Status",
      "Overdue",
      "Client",
      "Project",
      "Currency",
      "Total",
      "Net paid",
      "Outstanding",
      "Created at (UTC)",
      "Finalized at (UTC)",
      "Due date",
      "Invoice ID",
    ]
      .map(csvTextCell)
      .join(","),
  ];
  for (const invoice of result.items) {
    const { payments } = invoice;
    lines.push(
      [
        csvTextCell(invoice.number ?? ""),
        csvTextCell(payments?.status ?? "draft"),
        payments?.overdue ?? false,
        csvTextCell(invoice.clientName),
        csvTextCell(invoice.projectName),
        csvTextCell(invoice.currency),
        invoice.total,
        payments?.netPaid,
        payments?.outstanding,
        csvTextCell(invoice.createdAt),
        csvTextCell(invoice.finalizedAt ?? ""),
        csvTextCell(invoice.dueDate ?? ""),
        csvTextCell(invoice.id),
      ].join(","),
    );
  }
  const body = csvBody(lines);
  if (Buffer.byteLength(body, "utf8") > 4_000_000) throw new ApiError("INVOICE_EXPORT_LIMIT");
  return download(
    "invoices.csv",
    body,
    result.timeZone,
    result.timeZoneFallback,
    result.from,
    result.to,
  );
}
