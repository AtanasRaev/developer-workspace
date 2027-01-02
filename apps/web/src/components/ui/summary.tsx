import type { ReactNode } from "react";
import { Icon, type IconName } from "./icon";

export function FigureStrip({ children }: { children: ReactNode }) {
  return (
    <dl className="grid grid-cols-2 gap-y-4 tabular-nums @min-[36rem]:grid-cols-3 @min-[60rem]:grid-cols-[repeat(4,minmax(0,1fr))_1.2fr] @min-[60rem]:divide-x">
      {children}
    </dl>
  );
}

export function Figure({
  icon,
  label,
  children,
  note,
  extra,
  loading,
}: {
  icon: IconName;
  label: string;
  children?: ReactNode;
  note?: ReactNode;
  extra?: ReactNode;
  loading: boolean;
}) {
  return (
    <div className="flex min-w-0 flex-wrap content-start items-center gap-x-1.5 gap-y-1 px-2 @max-[36rem]:last:col-span-2 @min-[36rem]:px-3">
      <dt className="flex w-full items-center gap-2 text-xs text-muted-foreground">
        <Icon name={icon} className="size-3.5" />
        {label}
      </dt>
      <dd className="min-h-7 min-w-0 text-[1.375rem] leading-7 font-semibold tracking-tight">
        {loading ? (
          <span aria-hidden="true" className="block h-6 w-20 max-w-full rounded-md bg-muted" />
        ) : (
          (children ?? "Unknown")
        )}
      </dd>
      {extra && <dd>{extra}</dd>}
      <dd className="min-h-4 w-full text-[0.6875rem] leading-4 text-muted-foreground @max-[20rem]:min-h-8">
        {note}
      </dd>
    </div>
  );
}

export function ProgressBar({ done, total }: { done: number; total: number }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 100 4"
      preserveAspectRatio="none"
      className="h-1 w-8 shrink-0 rounded-md bg-border"
    >
      <rect width={total ? (100 * done) / total : 0} height="4" className="fill-muted-foreground" />
    </svg>
  );
}

export function SummaryTable({
  children,
  label,
  heading,
}: {
  children: ReactNode;
  label: string;
  heading?: ReactNode;
}) {
  return (
    <div className="@container text-xs">
      {heading}
      <ul className="divide-y [&>li]:min-h-12" aria-label={label}>
        {children}
      </ul>
    </div>
  );
}
