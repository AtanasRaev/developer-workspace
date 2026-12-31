import type { ReactNode } from "react";
import { Icon, type IconName } from "@/components/ui/icon";
import { Share } from "@/components/app/budget-share";
import { duration } from "@/components/app/time-entries/duration";
import { toLocalTime } from "@/components/app/time-entries/to-local-time";
import { historyLabels, reportLabel } from "@/components/app/herdr-labels";
import { rowKey } from "@/components/app/work-history/query";
import type { Blocks } from "./read";

const muted = "text-muted-foreground";
const line = "flex flex-wrap justify-between gap-x-4 gap-y-1";
function Metric({
  icon,
  label,
  children,
  note,
}: {
  icon: IconName;
  label: string;
  children?: ReactNode;
  note?: ReactNode;
}) {
  return (
    <div className="grid min-w-0 content-start gap-1 px-4 py-2">
      <dt className="flex items-center gap-2 text-xs text-muted-foreground">
        <Icon name={icon} className="size-4" />
        {label}
      </dt>
      <dd className="text-xl font-semibold">{children ?? "Unknown"}</dd>
      {note && <dd className="text-xs text-muted-foreground">{note}</dd>}
    </div>
  );
}

type Money = Blocks["finances"];
function Amounts({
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
    <span className="text-sm font-normal">No amounts reported</span>
  );
}
function Missing({ finance }: { finance: Money }) {
  const seconds = finance.history.periods[0]!.noRateSeconds;
  return seconds > 0 ? (
    <span className="text-warning">Billable work without a rate · {duration(seconds)}</span>
  ) : null;
}
export function Figures({
  owner,
  archived,
  tasks,
  time,
  finances,
  github,
}: { owner: boolean; archived: boolean } & Partial<Blocks>) {
  const pulls = github?.pulls;
  return (
    <dl
      className={
        "grid grid-cols-2 gap-y-2 wrap-anywhere tabular-nums xl:divide-x " +
        (owner ? "sm:grid-cols-3 xl:grid-cols-5" : "sm:grid-cols-3")
      }
    >
      <Metric
        icon="tasks"
        label={archived ? "Archived tasks completed" : "Tasks completed"}
        note={
          tasks && tasks.all > 0 ? (
            <svg
              aria-hidden="true"
              viewBox="0 0 100 4"
              preserveAspectRatio="none"
              className="mt-1 h-1 w-full rounded-full bg-muted"
            >
              <rect height="4" width={(100 * tasks.done) / tasks.all} className="fill-primary" />
            </svg>
          ) : null
        }
      >
        {tasks && (
          <>
            {tasks.done}{" "}
            <span className="text-base font-normal text-muted-foreground">of {tasks.all}</span>
          </>
        )}
      </Metric>
      <Metric
        icon="time"
        label={owner ? "Tracked this month" : "Your time this month"}
        note={time && time.from.slice(0, 7)}
      >
        {time && duration(time.seconds)}
      </Metric>
      {owner && (
        <Metric icon="time" label="Billable this month">
          {time && "parts" in time && time.parts ? duration(time.parts[0]) : undefined}
        </Metric>
      )}
      <Metric icon="orbit" label="Open pull requests">
        {github?.state.status === "disconnected"
          ? "Not connected"
          : pulls && (
              <>
                {pulls.items.length}
                {pulls.hasNext ? " or more" : ""}
              </>
            )}
      </Metric>
      {owner && (
        <Metric
          icon="clients"
          label="Estimated earnings this month"
          note={finances && <Missing finance={finances} />}
        >
          {finances && <Amounts finance={finances} field="estimated" />}
        </Metric>
      )}
    </dl>
  );
}

export function Time({ time }: { time: Blocks["time"] }) {
  const { seconds, items, zone } = time;
  const parts = "parts" in time ? time.parts : undefined;
  const choices = items.map((item) => ({
    id: item.task?.id ?? item.id,
    name:
      item.task?.title ||
      item.description ||
      (item.kind === "session" ? "Timer session" : "Time entry"),
    archived: item.task?.archived,
  }));
  const labels = historyLabels(choices);
  return (
    <div className="grid min-w-0 gap-3 px-5 py-4 tabular-nums">
      <p className={line}>
        <strong className="text-xl">{duration(seconds)}</strong>
        <span className={muted}>
          {time.from.slice(0, 7)} · {zone}
        </span>
      </p>
      {parts && (
        <>
          <svg
            aria-hidden="true"
            viewBox={"0 0 " + (seconds || 1) + " 1"}
            preserveAspectRatio="none"
            className="h-2 w-full rounded-full bg-muted"
          >
            <rect height="1" width={parts[0]} className="fill-primary" />
            <rect height="1" x={parts[0]} width={parts[1]} className="fill-info" />
          </svg>
          <div className={line + " text-xs"}>
            <span>
              <span className="mr-1 inline-block size-2 rounded-sm bg-primary" />
              Billable · {duration(parts[0])}
            </span>
            <span>
              <span className="mr-1 inline-block size-2 rounded-sm bg-info" />
              Non-billable · {duration(parts[1])}
            </span>
            {parts[2] > 0 && <span>No billing decision · {duration(parts[2])}</span>}
          </div>
        </>
      )}
      {!items.length && <p>No saved work this month.</p>}
      {items.map((item, index) => (
        <div key={rowKey(item)} className={line + " border-t pt-3"}>
          <bdi>{reportLabel(labels, choices[index]!)}</bdi>
          <span>
            <time dateTime={item.endedAt} className="mr-2 text-xs text-muted-foreground">
              {toLocalTime(item.endedAt, zone).value.slice(0, 10)}
            </time>
            {item.inRangeSeconds !== item.workedSeconds && "In period "}
            {duration(item.inRangeSeconds)}
          </span>
        </div>
      ))}
    </div>
  );
}
export function Finances({ finance }: { finance: Money }) {
  const { history, rate, budget } = finance;
  return (
    <div className="grid gap-3 px-5 py-4 tabular-nums">
      <p className={line}>
        <span className={muted}>Current hourly rate</span>
        {rate ? rate.amount + " " + rate.currency : "No rate set"}
      </p>
      <h3 className="border-t pt-3 font-semibold">This month · {history.from.slice(0, 7)}</h3>
      {(["estimated", "invoiced", "received"] as const).map((field) => (
        <div key={field} className={line}>
          <span className={muted}>
            {{ estimated: "Estimated earnings", invoiced: "Invoiced", received: "Received" }[field]}
          </span>
          <span className="text-right">
            <Amounts finance={finance} field={field} />
          </span>
        </div>
      ))}
      <Missing finance={finance} />
      <div className="grid gap-2 border-t pt-3">
        <h3 className="font-semibold">Project budget · All time</h3>
        {budget ? (
          <>
            <div className={line}>
              <span>
                {budget.used} of {budget.budget.amount} {budget.budget.currency} used
              </span>
              {budget.remaining.startsWith("-") && (
                <strong className="text-warning">Over budget</strong>
              )}
            </div>
            <div>
              <Share percent={budget.usagePercent} />
            </div>
            {budget.otherCurrencies.map((m) => (
              <p key={m.currency}>
                Outside this budget · {m.amount} {m.currency}
              </p>
            ))}
            {budget.unratedSeconds > 0 && (
              <p>Billable work without a rate · {duration(budget.unratedSeconds)}</p>
            )}
          </>
        ) : (
          <p>No budget set.</p>
        )}
      </div>
    </div>
  );
}
