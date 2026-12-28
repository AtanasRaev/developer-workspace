import {
  projectCurrencyMinorUnitDigits,
  type ProjectCurrency,
} from "@devws/contracts/project-values";
import { csvTextCell } from "@/lib/csv";

export function exportJson(value: unknown): string {
  // Date and Prisma Decimal already return strings from toJSON.
  return JSON.stringify(value, (_key, field: unknown) =>
    typeof field === "bigint" ? field.toString() : field,
  );
}

export const TIME_CSV_HEADER = "Project,Work date (UTC),Duration (seconds),Billable\r\n";
export const INVOICE_CSV_HEADER =
  "Invoice ID,Number,Project,Client,Currency,Total,Created at (UTC),Finalized at (UTC),Due date\r\n";

interface TimeCsvRow {
  startsAt: Date;
  endsAt: Date;
  billable: boolean | null | undefined;
}

export function timeCsvRow(entry: TimeCsvRow, projectName: string) {
  const day = entry.startsAt.toISOString().slice(0, 10);
  const seconds = Math.round((entry.endsAt.getTime() - entry.startsAt.getTime()) / 1000);
  return `${csvTextCell(projectName)},${day},${seconds},${entry.billable === undefined ? "" : entry.billable === true}\r\n`;
}

interface InvoiceCsvRow {
  id: string;
  number: bigint | null;
  projectName: string;
  clientName: string;
  currency: ProjectCurrency;
  total: { toFixed: (places: number) => string };
  createdAt: Date;
  finalizedAt: Date | null;
  dueDate: Date | null;
}

export function invoiceCsvRow(invoice: InvoiceCsvRow) {
  return (
    [
      invoice.id,
      invoice.number ?? "",
      csvTextCell(invoice.projectName),
      csvTextCell(invoice.clientName),
      invoice.currency,
      invoice.total.toFixed(projectCurrencyMinorUnitDigits(invoice.currency)),
      invoice.createdAt.toISOString(),
      invoice.finalizedAt?.toISOString() ?? "",
      invoice.dueDate?.toISOString().slice(0, 10) ?? "",
    ].join(",") + "\r\n"
  );
}
