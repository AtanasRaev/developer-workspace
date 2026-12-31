import type {
  DevelopmentCostReport,
  FinanceHistory,
  UninvoicedWork,
  WorkspaceInvoices,
} from "@devws/contracts";
import { chartBars, longestFirst, seriesKeys } from "@/components/app/finance-data";
import { reportLabel } from "@/components/app/herdr-labels";
import { formatDuration } from "@/components/app/time-entries/duration";
import { Chart, ProjectMark } from "./chart";

type Series = FinanceHistory["series"][number];
const panel = "grid min-w-0 grid-cols-1 gap-3 rounded-xl border bg-card p-4";
const title = "text-base font-semibold";
const muted = "text-muted-foreground";
const line = "grid min-w-0 gap-2 border-t pt-3 tabular-nums sm:grid-cols-3";
export const duration = (seconds: number) => formatDuration(seconds) || "0 s";

export function Metrics({
  history,
  balances,
  currencies,
}: {
  history: FinanceHistory;
  currencies: string[];
  balances: NonNullable<WorkspaceInvoices["allTimeTotals"]>;
}) {
  const cards = [
    ["Estimated earnings", "Billable work with a rate, by work date", "estimated"],
    ["Finalized invoices", "By finalization date", "invoiced"],
    [
      "Payments received",
      "By payment date, less reversals by reversal date. Can be negative.",
      "received",
    ],
    ["Draft invoices", "Saved total of unfinalized invoices", "drafts"],
    ["Outstanding", "Open balance on finalized invoices", "outstanding"],
    ["Overdue", "Open balance past the due date", "overdue"],
  ] as const;
  return (
    <dl className="grid gap-3 tabular-nums sm:grid-cols-2 lg:grid-cols-3">
      {cards.map(([name, detail, key]) => {
        const all = key === "drafts" || key === "outstanding" || key === "overdue";
        return (
          <div key={key} className={panel + " content-start"}>
            <dt className="font-semibold">
              {name}
              <span className={"block text-xs font-normal " + muted}>
                {all ? "All time" : "In this period"}
              </span>
            </dt>
            {currencies.map((code) => {
              const balance = all ? balances.find((b) => b.currency === code)?.[key] : undefined;
              const amount = all
                ? balance?.amount
                : history.series.find((s) => s.currency === code)?.totals[key];
              return (
                <dd key={code}>
                  {amount === undefined ? (
                    code + " · No amount reported"
                  ) : (
                    <strong className="text-lg">
                      {amount} {code}
                    </strong>
                  )}
                  {balance && (
                    <span className="block">
                      {balance.count} {balance.count === 1 ? "invoice" : "invoices"}
                    </span>
                  )}
                </dd>
              );
            })}
            {!currencies.length && <dd>No amounts reported</dd>}
            <dd className={muted}>{detail}</dd>
          </div>
        );
      })}
    </dl>
  );
}

type Project = DevelopmentCostReport["projects"][number];
export function ProjectWork({
  rows,
  codes,
  work,
  currency,
  path,
  projectLabels,
}: {
  rows: Project[] | undefined;
  codes: Set<string>;
  work: UninvoicedWork | null;
  currency?: string;
  path: string;
  projectLabels: Map<string, string>;
}) {
  function mark(
    p: Pick<Project, "projectId" | "projectName" | "archived" | "projectColor" | "projectIcon">,
  ) {
    const name = reportLabel(projectLabels, {
      id: p.projectId,
      name: p.projectName,
      archived: p.archived,
    });
    return (
      <bdi>
        <ProjectMark id={p.projectId} name={name} color={p.projectColor} icon={p.projectIcon} />
      </bdi>
    );
  }
  const matches = (c: { currency: string }) => !currency || c.currency === currency;
  const priced = rows
    ?.flatMap((p) => p.currencies.filter(matches).map((c) => ({ ...c, project: p })))
    .sort(longestFirst);
  const unpriced = rows
    ?.filter((p) => p.unratedBillableSeconds)
    .sort((a, b) => b.unratedBillableSeconds - a.unratedBillableSeconds);
  const available = work?.projects.flatMap((p) =>
    p.currencies.filter(matches).map((c) => ({ ...c, project: p })),
  );
  const blocked = work?.projects.filter(
    (p) => p.blocked.noRate.seconds || p.blocked.mixedCurrency.seconds,
  );
  const limit = "More than 500 projects. Select a shorter range.";
  return (
    <>
      {unpriced?.length ? (
        <section className={panel}>
          <h2 className={title}>Billable work without a rate</h2>
          <p>Estimated earnings exclude this time across all currencies.</p>
          {unpriced.map((p) => (
            <div key={p.projectId} className={line}>
              {mark(p)}
              <span>{duration(p.unratedBillableSeconds)}</span>
              <a
                className="underline"
                href={path + "/projects/" + p.projectId + "/settings#current-hourly-rate"}
              >
                Project rates
              </a>
            </div>
          ))}
        </section>
      ) : !rows ? (
        <p>Time without a rate is unavailable. {limit}</p>
      ) : null}
      <section className={panel}>
        <h2 className={title}>Invoice preparation · In this period</h2>
        <p className={muted}>
          Billable work by work date and project. Ready work has a complete rate in one currency and
          no invoice claim. Drafts reserve the work on their saved lines.
        </p>
        {available?.length ? (
          available.map(({ project, currency, ready, draft }) => (
            <div key={project.projectId + currency} className={line}>
              {mark(project)}
              <span>
                Ready to invoice · {duration(ready.seconds)}
                <strong className="block">
                  {ready.amount} {currency}
                </strong>
              </span>
              <span>
                In drafts · {duration(draft.seconds)}
                <strong className="block">
                  {draft.amount} {currency}
                </strong>
              </span>
            </div>
          ))
        ) : (
          <p>
            {work
              ? "No ready work or draft amounts reported."
              : "Ready work and drafts are unavailable. " + limit + " Or select a project."}
          </p>
        )}
        {available?.length
          ? [...codes]
              .filter((code) => !available.some((c) => c.currency === code))
              .map((code) => <p key={code}>{code} · No ready work or draft amounts reported.</p>)
          : null}
        {blocked?.length ? (
          <div className="grid gap-2 rounded-lg bg-muted p-3">
            <strong>Excluded from ready work · All currencies</strong>
            {blocked.map((p) => (
              <div key={p.projectId} className={line}>
                {mark(p)}
                {p.blocked.noRate.seconds > 0 && (
                  <span>Missing or incomplete rate · {duration(p.blocked.noRate.seconds)}</span>
                )}
                {p.blocked.mixedCurrency.seconds > 0 && (
                  <span>Mixed currencies · {duration(p.blocked.mixedCurrency.seconds)}</span>
                )}
              </div>
            ))}
          </div>
        ) : null}
      </section>
      <section className={panel}>
        <h2 className={title}>By project · In this period</h2>
        {priced?.length ? (
          priced.map(({ currency, project, pricedBillableSeconds, billableAmount }) => (
            <div key={project.projectId + currency} className={line}>
              {mark(project)}
              <span>Priced billable time · {duration(pricedBillableSeconds)}</span>
              <span>
                Estimated earnings ·{" "}
                <strong>
                  {billableAmount} {currency}
                </strong>
              </span>
            </div>
          ))
        ) : (
          <p>{rows ? "No priced billable time reported." : limit}</p>
        )}
      </section>
    </>
  );
}

export function Earnings({ series, history }: { series: Series; history: FinanceHistory }) {
  const { periods, currency } = series;
  const { top, bottom, ...chart } = chartBars(periods);
  const label = `Earnings · ${currency} by ${history.interval}`;
  return (
    <section className={panel}>
      <h2 className={title}>{label}</h2>
      <div className="flex flex-wrap gap-x-5 gap-y-1 tabular-nums">
        {top && (
          <span>
            Top · {top} {currency}
          </span>
        )}
        <span>Baseline · 0 {currency}</span>
        {bottom && (
          <span>
            Bottom · {bottom} {currency}
          </span>
        )}
      </div>
      <Chart {...chart} />
      <div aria-hidden="true">
        <div className="flex flex-wrap justify-between gap-3 text-xs">
          <span>{history.from}</span>
          {periods.length > 4 && (
            <span className="hidden sm:block">
              {history.periods[Math.floor(periods.length / 2)]!.from}
            </span>
          )}
          {history.to !== history.from && <span>{history.to}</span>}
        </div>
      </div>
      <details>
        <summary className="w-fit cursor-pointer font-medium underline">
          Show figures in a table · {currency}
        </summary>
        <div tabIndex={0} role="region" aria-label={label} className="mt-3 overflow-x-auto">
          <table
            aria-label={label}
            className="w-full text-right whitespace-nowrap tabular-nums [&_td]:p-2 [&_th]:p-2"
          >
            <thead>
              <tr>
                <th className="text-left">Period</th>
                <th>Estimated</th>
                <th>Invoiced</th>
                <th>Received</th>
              </tr>
            </thead>
            <tbody>
              {periods.map((values, i) => {
                const { from, to } = history.periods[i]!;
                return (
                  <tr key={from} className="border-t">
                    <th scope="row" className="text-left">
                      {from}
                      {from !== to && " – " + to}
                    </th>
                    {seriesKeys.map((key) => (
                      <td key={key}>{values[key]}</td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

export function Invoices({
  items,
  path,
  filters,
  recent = false,
  client = false,
}: {
  items: WorkspaceInvoices["items"];
  path: string;
  filters: Record<string, string>;
  recent?: boolean;
  client?: boolean;
}) {
  const query = new URLSearchParams(filters);
  if (!recent && !client) query.set("sort", "due");
  return (
    <section className={panel}>
      <h2 className={title}>
        {client
          ? "Latest invoices"
          : recent
            ? "Latest invoices · In this period"
            : "Outstanding invoices · All time"}
      </h2>
      <p className={muted}>
        {recent || client
          ? "Latest five by finalization date or draft creation date."
          : "First five by due date. Invoices without a due date come last."}{" "}
        Names are as saved on each invoice.
      </p>
      {!items.length && <p>{client ? "No invoices" : "No matching invoices."}</p>}
      {items.map((i) => (
        <div key={i.id} className={line}>
          <div>
            <a
              className="font-semibold underline"
              href={path + "/projects/" + i.projectId + "/invoices/" + i.id}
            >
              {i.number ? "INV-" + i.number : "Draft"}
            </a>
            <p>
              <bdi>{i.clientName}</bdi> · <bdi>{i.projectName}</bdi>
            </p>
          </div>
          <div>
            {i.payments
              ? { unpaid: "Unpaid", paid: "Paid", partially_paid: "Partially paid" }[
                  i.payments.status
                ]
              : "Draft"}
            {i.payments?.overdue && <strong> · Overdue</strong>}
            <p>{i.dueDate ? "Due " + i.dueDate : "No due date"}</p>
          </div>
          <div>
            Total · {i.total} {i.currency}
            <p>Open · {i.payments ? i.payments.outstanding + " " + i.currency : "Not finalized"}</p>
          </div>
        </div>
      ))}
      <a className="w-fit underline" href={path + "/invoices" + (query.size ? "?" + query : "")}>
        {client ? "All invoices of this client" : "All invoices"}
      </a>
    </section>
  );
}
