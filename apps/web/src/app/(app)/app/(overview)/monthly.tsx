import { useState, type ReactNode } from "react";
import type { DailyWork } from "@devws/contracts";
import { BarChart } from "@/components/app/bar-chart";
import { duration } from "@/components/app/time-entries/duration";
import { monthly } from "./activity-data";
import { CalendarControl } from "./calendar-control";

type Model = ReturnType<typeof monthly>;
function Dot({ tone }: { tone: string }) {
  return (
    <span
      aria-hidden="true"
      className={"mr-1 inline-block size-2.5 rounded-full bg-current " + tone}
    />
  );
}

function Bars({ model, billing }: { model: Model; billing: boolean }) {
  const series = billing ? model.billing : model.projects;
  const { calendar, days, peak } = model;
  const bars = days.flatMap((_, i) => {
    let bottom = 160;
    return series.flatMap(({ tone, values }) => {
      const height = (values[i]! / peak) * 158;
      bottom -= height;
      return height ? [{ tone, x: i * 40 + 6, y: bottom, height }] : [];
    });
  });
  return (
    <>
      <p className="text-xs text-muted-foreground">Daily maximum · {duration(peak)}</p>
      <BarChart bars={bars} width={28} count={calendar.length} baseline={160} />
      <div
        className="flex justify-between text-xs text-muted-foreground tabular-nums"
        aria-hidden="true"
      >
        {calendar.map((date, i) => (
          <span className="flex min-w-0 flex-1 justify-center whitespace-nowrap" key={date}>
            {(i % 5 === 0 && calendar.length - i > 3) || i === calendar.length - 1 ? i + 1 : null}
          </span>
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {series.map(({ tone, label, seconds }, i) => (
          <li key={i} className="flex min-w-0 gap-1">
            <span className="line-clamp-2 min-w-0" title={label}>
              <Dot tone={tone} />
              {label}
            </span>
            <span className="shrink-0">· {duration(seconds)}</span>
          </li>
        ))}
      </ul>
      <details>
        <summary className="cursor-pointer font-medium">Daily values</summary>
        <table className="w-full text-left text-xs">
          <caption className="sr-only">
            Time by day and {billing ? "billing decision" : "project"}
          </caption>
          <thead>
            <tr>
              <th>Day</th>
              <th>{billing ? "Billing" : "Project"}</th>
              <th>Time</th>
            </tr>
          </thead>
          <tbody>
            {days.map(({ date, seconds }, i) => (
              <tr key={date} className="border-t align-top">
                <th scope="row" className="py-2">
                  {date.slice(-2)}
                </th>
                <td className="px-2 py-2">
                  {series.map(({ label, values }, n) =>
                    values[i] ? (
                      <p key={n}>
                        {label} · {duration(values[i]!)}
                      </p>
                    ) : null,
                  )}
                </td>
                <td className="py-2">{duration(seconds)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}

function Ring({ model: { total, projects } }: { model: Model }) {
  let offset = 0;
  const segments = [];
  for (const { tone, seconds } of projects) {
    const share = (seconds / total) * 100;
    segments.push({ tone, share, start: offset });
    offset += share;
  }
  return (
    <>
      <div className="relative mx-auto grid aspect-square w-40 max-w-full place-items-center">
        <svg
          className="absolute inset-0 size-full -rotate-90"
          viewBox="0 0 100 100"
          aria-hidden="true"
        >
          {segments.map(({ tone, share, start }, i) => {
            return (
              <circle
                key={i}
                cx="50"
                cy="50"
                r="44"
                strokeWidth="10"
                stroke="currentColor"
                className={tone}
                fill="none"
                pathLength="100"
                strokeDasharray={share + " 100"}
                strokeDashoffset={-start}
              />
            );
          })}
        </svg>
        <strong className="max-w-28 text-center text-base">{duration(total)}</strong>
      </div>
      <ul className="grid gap-2 text-xs">
        {projects.map(({ label, tone, seconds }, i) => (
          <li key={i} className="flex flex-wrap items-baseline justify-between gap-x-2">
            <span className="line-clamp-2 min-w-0 flex-1" title={label}>
              <Dot tone={tone} />
              {label}
            </span>
            <span className="tabular-nums">
              {duration(seconds)} · {((100 * seconds) / total).toFixed(1)}%
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

const card =
  "@container grid min-w-0 grid-cols-1 content-start gap-4 rounded-xl border bg-card p-4 shadow-sm";
export function Monthly({
  value,
  max,
  choose,
  work,
  status,
}: {
  value: string;
  max: string;
  choose: (month: string) => void;
  work?: DailyWork;
  status: ReactNode;
}) {
  const [billing, setBilling] = useState(false);
  const model = work && monthly(work, value);
  const label = new Date(value + "-01").toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  });
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 xl:@min-[50rem]:grid-cols-[2fr_1fr]">
      <section data-slot="card" className={card} aria-labelledby="bars">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold" id="bars">
            Work activity
          </h2>
          <CalendarControl value={value} max={max} choose={choose} unit="month" />
        </header>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            {label}
            {model && " · " + duration(model.total)}
          </span>
          <select
            aria-label="Group work by"
            className="max-w-full rounded border bg-background p-1"
            value={billing ? "billing" : "project"}
            onChange={(event) => setBilling(event.target.value === "billing")}
          >
            <option value="project">By project</option>
            <option value="billing">By billing decision</option>
          </select>
        </div>
        {status}
        {model &&
          (model.total ? (
            <Bars model={model} billing={billing} />
          ) : (
            <p>No saved work this month.</p>
          ))}
      </section>
      <section data-slot="card" className={card} aria-labelledby="ring">
        <header className="flex flex-wrap items-baseline justify-between gap-1">
          <h2 className="text-base font-semibold" id="ring">
            Time by project
          </h2>
          <span className="text-xs text-muted-foreground">{label}</span>
        </header>
        {model ? (
          model.total ? (
            <Ring model={model} />
          ) : (
            <p>No project time this month.</p>
          )
        ) : (
          <p>See Work activity for the status of this month.</p>
        )}
      </section>
    </div>
  );
}
