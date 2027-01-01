import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/ui/icon";
import type { FinanceHistory } from "@devws/contracts";
import { duration } from "../time-entries/duration";
export function MonthLabel({ from }: { from: string }) {
  return (
    <time dateTime={from.slice(0, 7)}>
      {new Date(from).toLocaleDateString("en-US", {
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      })}
    </time>
  );
}
export function Placeholder() {
  return <span aria-hidden="true" className="block h-[1lh] w-20 max-w-full rounded bg-muted" />;
}
export function Metric({
  icon,
  label,
  loading,
  children,
  note,
}: {
  icon: IconName;
  label: string;
  loading: boolean;
  children?: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="grid min-w-0 content-start gap-1 px-4 py-2">
      <dt className="flex items-center gap-2 text-xs text-muted-foreground">
        <Icon name={icon} className="size-4" />
        {label}
      </dt>
      <dd className="min-h-[1lh] text-xl font-semibold max-sm:min-h-[2lh]">
        {loading ? <Placeholder /> : (children ?? "Unknown")}
      </dd>
      <dd className="text-xs text-muted-foreground max-sm:min-h-8 sm:empty:hidden">{note}</dd>
    </div>
  );
}

type Money = { history: FinanceHistory };
export function Amounts({
  finance,
  field,
}: {
  finance: Money;
  field: "estimated" | "invoiced" | "received";
}) {
  const { series } = finance.history;
  return series.length ? (
    series.map((r) => (
      <span key={r.currency} className="block">
        {r.totals[field]} {r.currency}
      </span>
    ))
  ) : (
    <span className="block text-sm font-normal">No amounts reported</span>
  );
}
export function Missing({ finance }: { finance: Money }) {
  const seconds = finance.history.periods[0]!.noRateSeconds;
  return seconds > 0 ? (
    <span className="text-warning">Billable work without a rate · {duration(seconds)}</span>
  ) : null;
}
