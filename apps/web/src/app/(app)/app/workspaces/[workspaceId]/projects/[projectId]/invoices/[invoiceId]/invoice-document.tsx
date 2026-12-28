import type { InvoiceItem } from "@devws/contracts";
import { formatDuration } from "@/components/app/time-entries/duration";

function WorkTime({ value }: { value: string }) {
  return (
    <time className="whitespace-nowrap" dateTime={value}>
      {value.slice(0, 10)} {value.slice(11, 19)}
    </time>
  );
}

export function InvoiceDocument({ invoice }: { invoice: InvoiceItem }) {
  return (
    <article className="grid gap-5 print:block print:space-y-5 print:bg-white print:text-black">
      <h1 className="text-2xl font-semibold">
        {invoice.number ? `Invoice #${invoice.number}` : "Draft invoice"}
      </h1>
      <dl className="grid gap-3">
        <div>
          <dt className="font-medium">Client</dt>
          <dd className="wrap-anywhere">{invoice.clientName}</dd>
        </div>
        <div>
          <dt className="font-medium">Project</dt>
          <dd className="wrap-anywhere">{invoice.projectName}</dd>
        </div>
        {invoice.finalizedAt ? (
          <div>
            <dt className="font-medium">Finalized (UTC)</dt>
            <dd>
              <WorkTime value={invoice.finalizedAt} />
            </dd>
          </div>
        ) : null}
        {invoice.dueDate ? (
          <div>
            <dt className="font-medium">Due date</dt>
            <dd>
              <time dateTime={invoice.dueDate}>{invoice.dueDate}</time>
            </dd>
          </div>
        ) : null}
      </dl>
      <div
        role="region"
        aria-label="Invoice lines"
        tabIndex={0}
        className="min-w-0 overflow-x-auto print:overflow-visible"
      >
        <table className="w-full border-collapse text-sm wrap-normal [&_td:not(:first-child)]:whitespace-nowrap">
          <caption className="sr-only">Invoice lines</caption>
          <thead className="text-left">
            {!invoice.number ? (
              <tr className="hidden print:table-row">
                <th colSpan={4} className="bg-white p-2 text-black">
                  Draft invoice
                </th>
              </tr>
            ) : null}
            <tr className="border-b">
              <th scope="col" className="p-2">
                Work interval (UTC)
              </th>
              <th scope="col" className="p-2">
                Duration
              </th>
              <th scope="col" className="p-2">
                Hourly rate ({invoice.currency})
              </th>
              <th scope="col" className="p-2 text-right">
                Amount ({invoice.currency})
              </th>
            </tr>
          </thead>
          <tbody>
            {invoice.lines.map((line) => (
              <tr key={line.sourceEntryId} className="break-inside-avoid border-b">
                <td className="p-2">
                  {line.text !== null && <div className="wrap-anywhere">{line.text}</div>}
                  <WorkTime value={line.startsAt} />
                  {" – "}
                  <WorkTime value={line.endsAt} />
                </td>
                <td className="p-2">{formatDuration(line.durationSeconds)}</td>
                <td className="p-2 tabular-nums">
                  {line.rateBreakdown.length === 1 ? (
                    line.rateBreakdown[0]?.hourlyRate
                  ) : (
                    <ul className="space-y-1">
                      {line.rateBreakdown.map((segment, index) => (
                        <li key={index}>
                          {segment.hourlyRate}
                          <br />
                          {formatDuration(segment.billableSeconds)} · {segment.amount}{" "}
                          {invoice.currency}
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
                <td className="p-2 text-right tabular-nums">{line.amount}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="print:table-row-group">
            <tr className="font-semibold">
              <th colSpan={3} scope="row" className="p-2 text-left">
                Total
              </th>
              <td className="p-2 text-right tabular-nums">
                {invoice.total} {invoice.currency}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    </article>
  );
}
