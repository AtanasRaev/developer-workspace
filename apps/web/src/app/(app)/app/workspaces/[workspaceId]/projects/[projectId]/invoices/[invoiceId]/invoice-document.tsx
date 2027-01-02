import type { InvoiceItem } from "@devws/contracts";
import type { ReactNode } from "react";
import { formatDuration } from "@/components/app/time-entries/duration";
import "./invoice.css";

type DocumentProps = { invoice: InvoiceItem; zone: string };

export function workTimeFormatter(zone: string) {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: zone,
    dateStyle: "short",
    timeStyle: "medium",
  });
}

export function WorkTime({ value, zone }: { value: string; zone: string }) {
  return (
    <time className="whitespace-nowrap" dateTime={value}>
      {workTimeFormatter(zone).format(new Date(value))}
    </time>
  );
}

export function InvoiceHeading({ invoice, zone }: DocumentProps) {
  return (
    <div className="grid gap-4 rounded-xl border bg-card p-4 print:border-0 print:bg-white print:p-0">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold">
          {invoice.number ? "INV-" + invoice.number : "Draft invoice"}
        </h1>
        {!invoice.number && (
          <span className="font-mono text-muted-foreground print:hidden">
            {invoice.id.slice(-8)}
          </span>
        )}
        {!invoice.number && (
          <strong className="ms-auto print:hidden">
            {invoice.total} {invoice.currency}
          </strong>
        )}
      </div>
      <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4 print:grid-cols-2 [&_dd]:font-medium [&_dt]:text-xs [&_dt]:text-muted-foreground print:[&_dt]:text-black">
        <div>
          <dt>Client</dt>
          <dd>
            <bdi>{invoice.clientName}</bdi>
          </dd>
        </div>
        <div>
          <dt>Project</dt>
          <dd>
            <bdi>{invoice.projectName}</bdi>
          </dd>
        </div>
        <div>
          <dt>
            {invoice.finalizedAt ? "Finalized" : "Created"} ({zone})
          </dt>
          <dd>
            <WorkTime value={invoice.finalizedAt ?? invoice.createdAt} zone={zone} />
          </dd>
        </div>
        <div>
          <dt>{invoice.dueDate ? "Due date" : "Due"}</dt>
          <dd>
            {invoice.dueDate ? (
              <time dateTime={invoice.dueDate}>{invoice.dueDate}</time>
            ) : (
              "No due date"
            )}
          </dd>
        </div>
      </dl>
    </div>
  );
}

export function InvoiceLines({
  invoice,
  zone,
  edit,
}: DocumentProps & { edit?: (index: number) => ReactNode }) {
  const columns = [
    "Work session",
    "Duration",
    "Hourly rate (" + invoice.currency + ")",
    "Amount (" + invoice.currency + ")",
  ];
  return (
    <section className="grid min-w-0 grid-cols-1 gap-3 print:block">
      <h3 className="font-semibold print:mb-2">
        Work sessions · {invoice.lines.length} ({zone})
      </h3>
      <table
        role="table"
        aria-label="Invoice lines"
        className="invoice-lines w-full table-fixed text-left tabular-nums"
      >
        <thead role="rowgroup" className="bg-muted print:bg-white">
          {!invoice.number && (
            <tr className="hidden print:table-row">
              <th colSpan={4}>Draft invoice</th>
            </tr>
          )}
          <tr role="row">
            {columns.map((label) => (
              <th key={label} role="columnheader" scope="col">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {invoice.lines.map((line, index) => (
            <tr
              key={line.sourceEntryId}
              role="row"
              className="break-inside-avoid border-b bg-card print:bg-white"
            >
              <td role="cell">
                {line.text && <bdi className="block font-medium wrap-anywhere">{line.text}</bdi>}
                <span className="text-xs text-muted-foreground print:text-black">
                  <WorkTime value={line.startsAt} zone={zone} /> –{" "}
                  <WorkTime value={line.endsAt} zone={zone} />
                </span>
                {edit?.(index)}
              </td>
              <td role="cell" data-label={columns[1]}>
                {formatDuration(line.durationSeconds)}
              </td>
              <td role="cell" data-label={columns[2]}>
                {line.rateBreakdown.length === 1 ? (
                  line.rateBreakdown[0]?.hourlyRate
                ) : (
                  <ul className="space-y-2">
                    {line.rateBreakdown.map((part, n) => (
                      <li key={n}>
                        {part.hourlyRate}
                        <br />
                        {formatDuration(part.billableSeconds)} · {part.amount} {invoice.currency}
                      </li>
                    ))}
                  </ul>
                )}
              </td>
              <td role="cell" data-label={columns[3]}>
                {line.amount}
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot role="rowgroup" className="print:table-row-group">
          <tr role="row" className="break-inside-avoid font-semibold">
            <th colSpan={3} scope="row">
              Total
            </th>
            <td>
              {invoice.total} {invoice.currency}
            </td>
          </tr>
        </tfoot>
      </table>
    </section>
  );
}
