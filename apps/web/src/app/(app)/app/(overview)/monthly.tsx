import { useHydrated } from "@/components/app/use-hydrated";
import { shortDuration, shortDay, projectShare, monthLabel } from "@/lib/display";
import { Icon } from "@/components/ui/icon";
import { useState, useRef, useLayoutEffect } from "react";
import { Dot, paint, type Palette } from "./project-paint";
import { BarChart } from "@/components/app/bar-chart";
import { CardHeader } from "./card-header";
import { type monthly, timeScale, segmentSizes } from "./activity-data";
import { useReport } from "./use-report";
import { CalendarControl } from "./calendar-control";

type Model = ReturnType<typeof monthly>;
function Bars({
  model,
  select,
  billing,
  today,
  paints,
}: {
  model?: Model;
  select: (date: string) => void;
  billing: boolean;
  today: string;
  paints: Palette;
}) {
  const ref = useReport();
  const [selected, setSelected] = useState(0);
  if (!model) return null;
  if (!model.total)
    return <p className="place-self-center text-muted-foreground">No saved work this month.</p>;
  const series = billing ? model.billing : model.projects;
  const { calendar, days, peak } = model;
  const ticks = timeScale(peak);
  const current = calendar.indexOf(today);
  const bars = days.flatMap((_, i) => {
    let bottom = 160;
    const heights = segmentSizes(
      series.map(({ values }) => (values[i]! / ticks.at(-1)!) * 160),
      4,
    );
    return series.flatMap(({ id, tone }, index) => {
      const height = heights[index]!;
      bottom -= height;
      return height
        ? [
            {
              tone,
              fill: paint(id ? paints.get(id) : undefined, "-bar"),
              x: i * 40 + 7,
              top: !heights.slice(index + 1).some(Boolean),
              y: bottom,
              height: height - 1.5,
            },
          ]
        : [];
    });
  });
  return (
    <div ref={ref} className="contents">
      <div className="overflow-x-auto pt-2">
        <div className="grid min-w-[18rem] grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-[0.6875rem] leading-4 text-muted-foreground tabular-nums @max-[35rem]:text-[0.625rem]">
          <div
            aria-hidden
            className="-my-2 flex h-40 flex-col-reverse justify-between text-right leading-4 @min-[35rem]:h-36"
          >
            {ticks.map((n) => (
              <span key={n}>{shortDuration(n, "axis")}</span>
            ))}
          </div>
          <div className="relative [&>svg]:h-36 @min-[35rem]:[&>svg]:h-32">
            <BarChart
              bars={bars}
              width={26}
              count={calendar.length}
              baseline={160}
              lines={ticks.length - 1}
            />
            <div className="absolute inset-0 flex">
              {calendar.map((date, i) => {
                const day = days[i];
                const label = shortDay(date, today);
                const start = i - ((new Date(date).getUTCDay() + 6) % 7);
                const week = days
                  .slice(Math.max(start, 0), start + 7)
                  .reduce((sum, d) => sum + d.seconds, 0);
                const tip =
                  day &&
                  [
                    label + " · " + shortDuration(day.seconds, "exact"),
                    ...series.flatMap((item) =>
                      item.values[i]
                        ? [item.label + " · " + shortDuration(item.values[i]!, "exact")]
                        : [],
                    ),
                    "Week in this month · " + shortDuration(week, "exact"),
                  ].join("\n");
                return (
                  <button
                    key={date}
                    type="button"
                    disabled={!day}
                    aria-label={tip ?? label}
                    title={tip}
                    tabIndex={i === selected ? 0 : -1}
                    aria-current={i === current ? "date" : undefined}
                    className="group relative min-w-0 flex-1 rounded-t-sm hover:bg-muted-foreground/10 focus-visible:-outline-offset-2 aria-[current=date]:bg-primary/10 @max-[35rem]:even:[&>span:first-child]:mt-5"
                    onFocus={() => setSelected(i)}
                    onClick={() => select(date)}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                      event.preventDefault();
                      const adjacent =
                        event.key === "ArrowRight"
                          ? event.currentTarget.nextElementSibling
                          : event.currentTarget.previousElementSibling;
                      if (adjacent instanceof HTMLButtonElement) adjacent.focus();
                    }}
                  >
                    <span
                      className={
                        "absolute top-full left-1/2 mt-1 w-max -translate-x-1/2 rounded-sm px-0.5 leading-4 whitespace-nowrap " +
                        (i === current
                          ? "bg-accent font-semibold text-accent-foreground"
                          : date > today
                            ? "text-[light-dark(#706e81,#90909f)]"
                            : "")
                      }
                    >
                      {i + 1}
                    </span>
                    {tip && (
                      <span
                        aria-hidden
                        className={
                          "pointer-events-none absolute top-1 z-10 hidden max-h-32 w-48 overflow-hidden rounded-md border bg-popover p-2 text-left whitespace-pre-line text-foreground shadow-sm group-focus-visible:block " +
                          (i < 15 ? "left-0" : "right-0")
                        }
                      >
                        {tip}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="col-start-2 h-5 @max-[35rem]:h-9" />
        </div>
      </div>
      <details>
        <summary
          data-row="values"
          className="min-h-6 w-fit cursor-pointer rounded-md py-1 text-[0.6875rem] leading-4 text-muted-foreground"
        >
          Daily values
        </summary>
        <p className="text-xs">Total time · {shortDuration(model.total, "exact")}</p>
        <ul className="grid gap-1 py-2 text-xs">
          {series.map(({ id, tone, label, seconds }, i) => (
            <li
              key={i}
              className="flex max-w-full min-w-0 items-center gap-1 @max-[21rem]:grid @max-[21rem]:w-full @max-[21rem]:grid-cols-[auto_minmax(0,1fr)]"
            >
              <Dot tone={tone} project={id ? paints.get(id) : undefined} />
              <span className="min-w-0 flex-1 truncate" title={label}>
                {label}
              </span>
              <span className="shrink-0 @max-[21rem]:col-span-2">
                {shortDuration(seconds, "exact")}
              </span>
            </li>
          ))}
        </ul>
        <table className="w-full text-left text-xs [&_th:first-child]:w-[15%] [&_th:last-child]:w-[25%]">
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
                        {label} · {shortDuration(values[i]!, "exact")}
                      </p>
                    ) : null,
                  )}
                </td>
                <td className="py-2">{shortDuration(seconds, "exact")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

function Ring({ model: { total, projects }, paints }: { model: Model; paints: Palette }) {
  let offset = 0;
  const segments = [];
  const shares = segmentSizes(
    projects.map(({ seconds }) => (seconds / total) * 100),
    1.5,
  );
  for (const [index, { id, tone }] of projects.entries()) {
    const share = shares[index]!;
    segments.push({
      tone,
      share,
      start: offset,
      stroke: paint(id ? paints.get(id) : undefined, "-ring"),
    });
    offset += share;
  }
  return (
    <div className="grid min-w-0 items-center gap-2 px-4 pb-3 @min-[21rem]:grid-cols-[clamp(6.875rem,34cqw,10.625rem)_minmax(0,1fr)]">
      <div className="mx-auto grid w-full max-w-[10.625rem] place-items-center gap-2">
        <svg
          className="col-start-1 row-start-1 aspect-square w-full -rotate-90"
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
                strokeDasharray={(projects.length === 1 ? share : share - 0.5) + " 100"}
                strokeDashoffset={-start}
              />
            );
          })}
        </svg>
        <strong className="col-start-1 max-w-24 text-center text-sm @min-[10rem]:row-start-1 @min-[28rem]:text-lg">
          {shortDuration(total)}
          <span className="block text-xs font-normal text-muted-foreground">Total time</span>
        </strong>
      </div>
      <ul className="grid min-w-0 divide-y text-xs">
        {projects.map(({ id, label, tone, seconds }, i) => (
          <li
            key={i}
            className="flex min-h-11 min-w-0 items-center gap-1 @max-[21rem]:grid @max-[21rem]:grid-cols-[auto_minmax(0,1fr)] @min-[21rem]:min-h-9"
          >
            <Dot square tone={tone} project={id ? paints.get(id) : undefined} />
            <span className="min-w-0 flex-1 truncate" title={label}>
              {label}
            </span>
            <span
              className="tabular-nums @max-[21rem]:col-span-2"
              title={shortDuration(seconds, "exact")}
            >
              {shortDuration(seconds)}{" "}
              <span className="ml-1 text-[0.6875rem] text-muted-foreground">
                {projectShare(seconds, total)}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

const card =
  "@container grid min-h-[16.125rem] min-w-0 grid-cols-1 grid-rows-[auto_1fr] rounded-xl border bg-card";
export function Monthly({
  value,
  select,
  max,
  choose,
  model,
  today,
  paints,
  retry,
  error,
}: {
  value: string;
  select: (date: string) => void;
  max: string;
  choose: (month: string) => void;
  model?: Model;
  today: string;
  paints: Palette;
  retry: () => void;
  error?: string;
}) {
  const ready = useHydrated();
  const inline =
    ready && (!HTMLElement.prototype.showPopover || !CSS.supports("selector(:popover-open)"));
  const [billing, setBilling] = useState(false);

  const label = monthLabel(value);
  const failure = error && (
    <p className="place-self-center px-4">
      {error}{" "}
      <button className="min-h-6 underline" type="button" onClick={retry}>
        Try again
      </button>
    </p>
  );
  const trigger = useRef<HTMLButtonElement>(null);
  const picker = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!ready || inline) return;
    const button = trigger.current!;
    const menu = picker.current!;
    function place() {
      if (!menu.matches(":popover-open")) return;
      const rect = button.getBoundingClientRect();
      if (
        rect.bottom <= 0 ||
        rect.top >= window.innerHeight ||
        rect.right <= 0 ||
        rect.left >= window.innerWidth
      ) {
        menu.hidePopover();
        return;
      }
      const below = window.innerHeight - rect.bottom - 8;
      const above = rect.top - 8;
      const up = below < menu.scrollHeight + 2 && above > below;
      menu.style.maxHeight = Math.max(0, up ? above : below) + "px";
      menu.style.top = (up ? rect.top - menu.offsetHeight - 4 : rect.bottom + 4) + "px";
      menu.style.left =
        Math.max(
          4,
          Math.min(rect.right, document.documentElement.clientWidth - 4) - menu.offsetWidth,
        ) + "px";
    }
    const observer = new ResizeObserver(place);
    observer.observe(button);
    observer.observe(button.closest("main")!);
    observer.observe(menu);
    menu.addEventListener("toggle", place);
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      menu.removeEventListener("toggle", place);
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [ready, inline]);
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 @min-[64rem]:grid-cols-[minmax(0,2.18fr)_minmax(0,1fr)]">
      <section data-slot="card" className={card} aria-labelledby="bars">
        <CardHeader id="bars" title="Work activity">
          {billing && model && (
            <ul
              aria-label="Billing legend"
              className="flex flex-wrap gap-2 text-[0.6875rem] text-muted-foreground"
            >
              {model.billing.map(({ label, tone }) => (
                <li key={label} className="flex items-center gap-1">
                  <span className={"size-1.5 rounded-full bg-current " + tone} />
                  {label}
                </li>
              ))}
            </ul>
          )}
          <div
            className="flex rounded-md border bg-background p-0.5"
            role="group"
            aria-label="Group work by"
          >
            {["By project", "Billable"].map((item, i) => (
              <button
                type="button"
                key={item}
                disabled={!ready}
                aria-pressed={billing === Boolean(i)}
                className="rounded-md px-2.5 py-1 text-[0.6875rem] text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground"
                onClick={() => setBilling(Boolean(i))}
              >
                {item}
              </button>
            ))}
          </div>
          <div className="relative max-w-full @max-[28rem]:ml-auto">
            <button
              ref={trigger}
              hidden={inline}
              type="button"
              className="flex items-center gap-1 rounded-md py-1 text-muted-foreground"
              popoverTarget="month-picker"
              aria-label={"Choose month, " + label}
            >
              {label}
              <Icon name="down" className="size-3.5" />
            </button>
            <div
              ref={picker}
              id="month-picker"
              popover={inline ? undefined : "auto"}
              className={
                inline
                  ? undefined
                  : "fixed inset-auto m-0 max-w-[calc(100vw-8px)] overflow-auto rounded-xl border bg-popover p-3 text-foreground shadow-lg"
              }
            >
              <CalendarControl value={value} max={max} choose={choose} unit="month" />
              <div hidden={inline} className="mt-3 grid grid-cols-3 gap-1">
                {Array.from({ length: 12 }, (_, i) => {
                  const date = value.slice(0, 5) + String(i + 1).padStart(2, "0");
                  return (
                    <button
                      key={date}
                      disabled={date > max}
                      type="button"
                      aria-pressed={value === date}
                      className="rounded-md py-2 hover:bg-muted disabled:opacity-50 aria-pressed:bg-accent"
                      onClick={(event) => {
                        choose(date);
                        event.currentTarget.closest<HTMLElement>("[popover]")?.hidePopover();
                      }}
                    >
                      {monthLabel(date, true)}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </CardHeader>
        <div className="grid min-h-[12.75rem] min-w-0 content-center px-4 @max-[35rem]:min-h-[14rem]">
          {failure || (!model && <p className="place-self-center">Loading monthly work…</p>)}
          <Bars key={value} {...{ today, paints, select }} model={model} billing={billing} />
        </div>
      </section>
      <section data-slot="card" className={card + " self-start"} aria-labelledby="ring">
        <CardHeader id="ring" title="Time by project">
          <span className="text-muted-foreground">{label.split(" ")[0]}</span>
        </CardHeader>
        {model ? (
          model.total ? (
            <Ring paints={paints} model={model} />
          ) : (
            <p className="place-self-center text-muted-foreground">No project time this month.</p>
          )
        ) : (
          failure || <p className="place-self-center">Loading…</p>
        )}
      </section>
    </div>
  );
}
