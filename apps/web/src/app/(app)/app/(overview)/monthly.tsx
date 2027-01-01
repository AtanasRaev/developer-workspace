import { useState, type ReactNode } from "react";
import { Dot, paint, type Palette } from "./project-paint";
import { BarChart } from "@/components/app/bar-chart";
import { duration } from "@/components/app/time-entries/duration";
import { type monthly, timeScale } from "./activity-data";
import { CalendarControl } from "./calendar-control";

type Model = ReturnType<typeof monthly>;
function Bars({
  model,
  billing,
  today,
  paints,
}: {
  model: Model;
  billing: boolean;
  today: string;
  paints: Palette;
}) {
  const series = billing ? model.billing : model.projects;
  const { calendar, days, peak } = model;
  const ticks = timeScale(peak);
  const current = calendar.indexOf(today);
  const bars = days.flatMap((_, i) => {
    let bottom = 160;
    return series.flatMap(({ id, tone, values }) => {
      const height = (values[i]! / ticks.at(-1)!) * 160;
      bottom -= height;
      return height
        ? [
            {
              tone,
              fill: paint(id ? paints.get(id) : undefined, "-bar"),
              x: i * 40 + 6,
              y: bottom,
              height: Math.max(height * 0.65, height - 1.5),
            },
          ]
        : [];
    });
  });
  return (
    <>
      <div
        aria-hidden="true"
        className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 pt-2 text-[11px] leading-4 text-muted-foreground tabular-nums"
      >
        <div className="-my-2 flex h-44 flex-col-reverse justify-between text-right leading-4">
          {ticks.map((n) => (
            <span key={n}>{n ? duration(n) : "0"}</span>
          ))}
        </div>
        <BarChart
          bars={bars}
          width={28}
          count={calendar.length}
          baseline={160}
          lines={ticks.length - 1}
        />
        <div className="col-start-2 flex">
          {calendar.map((date, i) => (
            <span className="flex min-w-0 flex-1 justify-center whitespace-nowrap" key={date}>
              {i === current ? (
                <span
                  aria-current="date"
                  className="rounded bg-primary px-0.5 font-semibold text-primary-foreground"
                >
                  {i + 1}
                </span>
              ) : ((i % 5 === 0 && calendar.length - i > 3) || i === calendar.length - 1) &&
                (current < 0 || Math.abs(i - current) > 3) ? (
                i + 1
              ) : null}
            </span>
          ))}
        </div>
      </div>
      <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {series.map(({ id, tone, label, seconds }, i) => (
          <li key={i} className="flex max-w-full min-w-0 items-center gap-1">
            <Dot tone={tone} project={id ? paints.get(id) : undefined} />
            <span className="truncate" title={label}>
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

function Ring({ model: { total, projects }, paints }: { model: Model; paints: Palette }) {
  let offset = 0;
  const segments = [];
  for (const { id, tone, seconds } of projects) {
    const share = (seconds / total) * 100;
    segments.push({
      tone,
      share,
      start: offset,
      stroke: paint(id ? paints.get(id) : undefined, "-ring"),
    });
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
          {segments.map(({ tone, share, start, stroke }, i) => {
            return (
              <circle
                key={i}
                cx="50"
                cy="50"
                r="44"
                strokeWidth="10"
                stroke={stroke}
                className={tone}
                fill="none"
                pathLength="100"
                strokeDasharray={
                  (projects.length === 1 ? share : Math.max(share * 0.65, share - 0.5)) + " 100"
                }
                strokeDashoffset={-start}
              />
            );
          })}
        </svg>
        <strong className="max-w-28 text-center text-base">{duration(total)}</strong>
      </div>
      <ul className="grid gap-2 text-xs">
        {projects.map(({ id, label, tone, seconds }, i) => (
          <li key={i} className="flex min-w-0 items-center gap-2">
            <Dot tone={tone} project={id ? paints.get(id) : undefined} />
            <span className="min-w-0 flex-1 truncate" title={label}>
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
  model,
  today,
  paints,
  status,
}: {
  value: string;
  max: string;
  choose: (month: string) => void;
  model?: Model;
  today: string;
  paints: Palette;
  status: ReactNode;
}) {
  const [billing, setBilling] = useState(false);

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
            <Bars {...{ today, paints }} model={model} billing={billing} />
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
            <Ring paints={paints} model={model} />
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
