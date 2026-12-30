import type { FinanceHistory } from "@devws/contracts";
import { SUPPORTED_PROJECT_CURRENCIES } from "@devws/contracts/project-values";
import type { Period } from "@/components/app/finance-data";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";

const outline = buttonVariants({ variant: "outline" });
const row = "flex flex-wrap items-end gap-3";
const field = "grid min-w-0 gap-1 font-medium";
function hidden(values: Record<string, string>) {
  return Object.entries(values).map(([name, value]) => (
    <input key={name} type="hidden" name={name} value={value} />
  ));
}

export function FinanceFilterLabels({
  filters,
  projectLabels,
  clientLabels,
}: {
  filters: Period["filters"];
  projectLabels: Map<string, string>;
  clientLabels: Map<string, string>;
}) {
  return (
    <>
      {filters.projectId && (
        <>
          Project · <bdi>{projectLabels.get(filters.projectId)}</bdi> ·{" "}
        </>
      )}
      {filters.clientId && (
        <>
          Client · <bdi>{clientLabels.get(filters.clientId)}</bdi> ·{" "}
        </>
      )}
      {filters.currency && <>{filters.currency} · </>}
    </>
  );
}

export function Controls({
  path,
  period,
  history,
  projectLabels,
  clientLabels,
  now,
}: {
  path: string;
  period: Period;
  history: FinanceHistory;
  projectLabels: Map<string, string>;
  clientLabels: Map<string, string>;
  now: Date;
}) {
  const { filters, selection } = period;
  function select(name: keyof typeof filters, title: string, choices: Map<string, string>) {
    return (
      <label className={field}>
        {title}
        <Select name={name} defaultValue={filters[name] ?? ""}>
          <option value="">All</option>
          {[...choices].map(([id, label]) => (
            <option key={id} value={id} dir="auto">
              {label}
            </option>
          ))}
        </Select>
      </label>
    );
  }
  return (
    <PeriodControls path={path} period={period} now={now} zone={history}>
      <form
        action={path}
        method="get"
        autoComplete="off"
        className="grid grid-cols-2 items-end gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,0.65fr)_auto_auto]"
      >
        {hidden(selection)}
        {select("projectId", "Project", projectLabels)}
        {select("clientId", "Client", clientLabels)}
        {select("currency", "Currency", new Map(SUPPORTED_PROJECT_CURRENCIES.map((c) => [c, c])))}
        <Button type="submit">Apply</Button>
        <a
          className={outline + " max-md:col-span-2"}
          href={path + "?" + new URLSearchParams(selection)}
        >
          Clear filters
        </a>
      </form>
      <p className="text-muted-foreground">
        <FinanceFilterLabels {...{ filters, projectLabels, clientLabels }} />
        Work uses the current project client. Invoices and payments use the saved invoice client.
      </p>
    </PeriodControls>
  );
}

export function PeriodControls({
  path,
  period,
  now,
  zone,
  report = false,
  children,
}: {
  path: string;
  period: Period;
  now: Date;
  zone: Pick<FinanceHistory, "timeZone" | "timeZoneFallback">;
  report?: boolean;
  children?: React.ReactNode;
}) {
  const { filters, selection, previous, next } = period;
  const { from, to } = period.dates;
  const { timeZone, timeZoneFallback } = zone;
  const refresh = report && "from" in selection ? { start: from, end: to } : selection;
  const href = (dates: Record<string, string>) =>
    path + "?" + new URLSearchParams({ ...dates, ...filters });
  const form = { action: path, method: "get", autoComplete: "off", className: row };
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border bg-card p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label="Period" className="flex flex-wrap items-center gap-2">
          <div className="flex items-center justify-between gap-2 max-sm:w-full">
            {from.slice(0, 7) !== "0001-01" && (
              <a
                className={outline}
                aria-label="Previous month"
                title="Previous month"
                href={href({ month: previous })}
              >
                <span aria-hidden="true" className="text-xl leading-none">
                  ‹
                </span>
              </a>
            )}
            <strong className="tabular-nums sm:text-base">
              {from} – {to}
            </strong>
            {from.slice(0, 7) !== "9999-12" && (
              <a
                className={outline}
                aria-label="Next month"
                title="Next month"
                href={href({ month: next })}
              >
                <span aria-hidden="true" className="text-xl leading-none">
                  ›
                </span>
              </a>
            )}
          </div>
          <a className={outline} href={href({})}>
            This month
          </a>
          <a className={outline} href={href({ period: "today" })}>
            Today
          </a>
        </nav>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">
            Checked at{" "}
            <time dateTime={now.toISOString()}>{now.toLocaleString("en-GB", { timeZone })}</time> ·{" "}
            {timeZone}
            {timeZoneFallback && " (unknown account time zone, using UTC)"}
          </span>
          <a className={outline + " shrink-0"} href={href(refresh)}>
            Refresh
          </a>
        </div>
      </div>
      <details open={period.customRange}>
        <summary className="w-fit cursor-pointer font-medium underline">Choose dates</summary>
        <div className="mt-2 flex flex-wrap items-end gap-3 sm:gap-x-6">
          <form {...form}>
            {hidden(filters)}
            <label className={field}>
              Month
              <Input name="month" type="month" defaultValue={from.slice(0, 7)} required />
            </label>
            <Button type="submit" variant="outline">
              Show month
            </Button>
          </form>
          <form {...form}>
            {hidden(filters)}
            <label className={field}>
              Start date
              <Input type="date" name={report ? "start" : "from"} defaultValue={from} required />
            </label>
            <label className={field}>
              End date
              <Input type="date" name={report ? "end" : "to"} defaultValue={to} required />
            </label>
            <Button type="submit" variant="outline">
              {report ? "Show report" : "Show range"}
            </Button>
          </form>
        </div>
      </details>
      {children}
    </div>
  );
}
