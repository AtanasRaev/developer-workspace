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
  const { filters, selection, previous, next } = period;
  const { from, to, timeZone, timeZoneFallback } = history;
  const href = (dates: Record<string, string>) =>
    path + "?" + new URLSearchParams({ ...dates, ...filters });
  const form = { action: path, method: "get", autoComplete: "off", className: row };
  function select(name: keyof typeof filters, title: string, choices: Map<string, string>) {
    return (
      <label className={field + " flex-1 basis-40"}>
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
    <div className="grid min-w-0 grid-cols-1 gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <strong className="mr-auto text-base">
          {from} – {to}
        </strong>
        <span className="text-muted-foreground">
          Checked at{" "}
          <time dateTime={now.toISOString()}>{now.toLocaleString("en-GB", { timeZone })}</time> ·{" "}
          {timeZone}
          {timeZoneFallback && " (unknown account time zone, using UTC)"}
        </span>
        <a className={outline} href={href(selection)}>
          Refresh
        </a>
      </div>
      <div className={row}>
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
        {from.slice(0, 7) !== "0001-01" && (
          <a className={outline} href={href({ month: previous })}>
            Previous month
          </a>
        )}
        <a className={outline} href={href({})}>
          This month
        </a>
        {from.slice(0, 7) !== "9999-12" && (
          <a className={outline} href={href({ month: next })}>
            Next month
          </a>
        )}
        <a className={outline} href={href({ period: "today" })}>
          Today
        </a>
      </div>
      <form {...form}>
        {hidden(filters)}
        <label className={field}>
          Start date
          <Input type="date" name="from" defaultValue={from} required />
        </label>
        <label className={field}>
          End date
          <Input type="date" name="to" defaultValue={to} required />
        </label>
        <Button type="submit" variant="outline">
          Show range
        </Button>
      </form>
      <form {...form}>
        {hidden(selection)}
        {select("projectId", "Project", projectLabels)}
        {select("clientId", "Client", clientLabels)}
        {select("currency", "Currency", new Map(SUPPORTED_PROJECT_CURRENCIES.map((c) => [c, c])))}
        <Button type="submit">Apply</Button>
        <a className={outline} href={path + "?" + new URLSearchParams(selection)}>
          Clear filters
        </a>
      </form>
      <p className="text-muted-foreground">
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
        Work uses the current project client. Invoices and payments use the saved invoice client.
      </p>
    </div>
  );
}
