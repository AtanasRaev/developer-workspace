import { useEffect, useRef, useState } from "react";
import type { TimerSnapshot } from "@devws/contracts";
import type { HistoryLane } from "@devws/contracts/herdr-history";
import { axis, historyLabels } from "@/components/app/herdr-history-data";
import { shortDuration } from "@/lib/display";
import type { SavedDay } from "./activity-reads";
import { clip, clockMismatch, intervalSeconds } from "./activity-data";
import { paint, type Palette } from "./project-paint";

const hour = 3600000;
export function useTimeline(
  date: string,
  today: string,
  zone: string,
  day?: SavedDay,
  lanes: HistoryLane[] = [],
  running?: TimerSnapshot,
  eventTimes: number[] = [],
) {
  const bounds = axis(date, zone, []);
  const since = running?.runningSince;
  const [stamp, setStamp] = useState(() => Date.now());
  useEffect(() => {
    if (date !== today) return;
    const update = () => setStamp(Date.now());
    const first = setTimeout(update, 0);
    const midnight = setTimeout(update, Math.max(0, bounds.end - Date.now()));
    const timer = setInterval(update, since ? 10000 : 30000);
    return () => {
      clearTimeout(first);
      clearTimeout(midnight);
      clearInterval(timer);
    };
  }, [date, today, since, bounds.end]);
  const extended = axis(date, zone, lanes).extended;
  const now = date === today && stamp >= bounds.start && stamp < bounds.end ? stamp : undefined;
  const projects = day?.rows.map(({ item }) => item.project) ?? [];
  const startTime = since ? Math.max(Date.parse(since), bounds.start) : undefined;
  const live =
    running?.state === "running" && now !== undefined && startTime !== undefined && startTime <= now
      ? {
          project: { id: running.projectId, name: running.projectName },
          title: running.task?.title || running.description || "",
          intervals: [
            { start: new Date(startTime).toISOString(), end: new Date(now).toISOString() },
          ],
        }
      : undefined;
  const labels = historyLabels(live ? [...projects, live.project] : projects);
  const rows = (day?.rows ?? [])
    .map(({ item, spans }) => {
      const intervals = clip(spans ?? [], bounds);
      const mismatch = clockMismatch(item.inRangeSeconds, bounds.dayMs, spans && intervals);
      return {
        item,
        intervals: mismatch ? [] : intervals,
        mismatch,
        first: Date.parse(intervals[0]?.start ?? item.startedAt),
        name: labels.get(item.project.id)!,
        title:
          item.task?.title ||
          item.description ||
          (item.kind === "session" ? "Timer session" : "Time entry"),
        cut: Date.parse(item.startedAt) < bounds.start || Date.parse(item.endedAt) > bounds.end,
      };
    })
    .sort((a, b) => a.first - b.first);

  // Use elapsed hours from local midnight so a repeated hour has its own column.
  let early = bounds.end,
    late = bounds.start;
  function include(t: number) {
    early = Math.min(early, t);
    late = Math.max(late, t);
  }
  for (const row of rows)
    for (const span of row.intervals) {
      include(Date.parse(span.start));
      include(Date.parse(span.end));
    }
  if (!extended)
    for (const lane of lanes) {
      for (const span of lane.intervals) {
        include(Date.parse(span.start));
        include(Date.parse(span.end));
      }
      for (const mark of lane.marks) include(Date.parse(mark.time));
    }
  if (live) include(startTime!);
  for (const time of eventTimes) include(time);
  if (early > late) {
    early = bounds.start;
    late = bounds.end;
  }
  if (now !== undefined) include(now);
  const floor = (t: number) => bounds.start + Math.floor((t - bounds.start) / hour) * hour;
  const start = Math.max(bounds.start, Math.min(floor(early), bounds.end - 8 * hour));
  const end = Math.min(bounds.end, Math.max(start + 8 * hour, floor(late + hour - 1)));
  const fraction = (t: number) => (t - start) / (end - start);
  const ticks = Array.from(
    { length: Math.floor((end - start) / hour) + 1 },
    (_, i) => start + i * hour,
  );
  const position = (iso: string) => (fraction(Date.parse(iso)) * 10000).toFixed(3);
  const grid = ticks.map((t) => "M" + fraction(t) * 10000 + " 0v24").join("");
  return {
    bounds,
    mismatch: rows.some((row) => row.mismatch) && !!day?.rows.every((row) => row.spans),
    extended,
    rows,
    live: live && { ...live, name: labels.get(live.project.id)! },
    now,
    fraction,
    ticks,
    position,
    grid,
  };
}

export type Timeline = ReturnType<typeof useTimeline>;

function layout({ rows, live, fraction }: Timeline, width: number) {
  const ends: number[] = [];
  // Only the drawing uses the open interval. Reports use the saved rows.
  const drawing = rows.map(({ item, name, title, intervals }) => ({
    project: item.project,
    name,
    title,
    intervals,
    running: false,
  }));
  const blocks = [...drawing, ...(live ? [{ ...live, running: true }] : [])].flatMap((row) => {
    if (!row.intervals.length) return [];
    const spans = row.intervals.map((span) => {
      const { start, end } = span;
      const right = width * fraction(Date.parse(end));
      const x = Math.max(
        0,
        Math.min((row.running ? right : width) - 3, width * fraction(Date.parse(start))),
      );
      const size = Math.max(3, right - x - (row.running ? 0 : 2));
      return { x, size, start, end, seconds: row.running ? undefined : intervalSeconds(span) };
    });
    // Reserve the entire session, including its pauses, on one track.
    let track = ends.findIndex((end) => end <= spans[0]!.x);
    if (track < 0) track = ends.length;
    return spans.map(({ x, size, seconds, start, end }, i) => {
      if (i && x < ends[track]!) track = ends.length;
      ends[track] = x + size + 2;
      return { x, size, seconds, start, end, row, track, wide: width >= 400 && size >= 62 };
    });
  });
  const heights = ends.map(() => 20);
  for (const b of blocks) if (b.wide) heights[b.track] = 60;
  let height = 0;
  const offsets = heights.map((h) => {
    height += h + 4;
    return height - h - 4;
  });
  return { blocks, offsets, heights, height: Math.max(height, 24) };
}

export function TimelineChart({
  timeline,
  paints,
  time,
}: {
  timeline: Timeline;
  paints: Palette;
  time: (t: number) => string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => resize(entry!.contentRect.width));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  const { blocks, offsets, heights, height } = layout(timeline, width);
  const { ticks, fraction, now } = timeline;
  const step = Math.ceil((52 * ticks.length) / width);
  const xNow =
    now === undefined ? undefined : Math.max(1, Math.min(width - 1, width * fraction(now)));
  return (
    <div
      ref={ref}
      className="h-[5.75rem] overflow-y-auto"
      role="group"
      aria-label={timeline.live ? "Work intervals" : "Saved intervals"}
      tabIndex={height > 64 ? 0 : undefined}
    >
      {width > 0 && (
        <svg aria-hidden="true" width="100%" height={Math.max(92, height + 28)} className="block">
          {ticks.map((t, i) => {
            const x = width * fraction(t);
            const last = i === ticks.length - 1;
            return (
              <g key={t}>
                <path
                  d={`M${x} 22v${Math.max(height, 70)}`}
                  className="stroke-border"
                  strokeDasharray="3 3"
                />
                {(xNow === undefined || Math.abs(x - xNow) > 54) &&
                  (last || (i % step === 0 && width - x > 68)) && (
                    <text
                      x={x}
                      y="14"
                      textAnchor={last ? "end" : i ? "middle" : "start"}
                      className="fill-muted-foreground text-[11px] tabular-nums"
                    >
                      {time(t).slice(0, 5)}
                    </text>
                  )}
              </g>
            );
          })}
          {blocks.map(({ x, size, seconds, start, end, track, row, wide }, i) => {
            const p = paints.get(row.project.id)!;
            const y = 28 + offsets[track]!;
            return (
              <g key={i} className={p.tone} data-running={row.running || undefined}>
                <title>
                  {[
                    row.name,
                    row.title,
                    time(Date.parse(start)) + " – " + time(Date.parse(end)),
                    seconds === undefined ? "Running" : shortDuration(seconds, "exact"),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </title>
                {/* SVG centers its stroke on the edge. Keep it inside the interval. */}
                <rect
                  transform="translate(.5 .5)"
                  x={x}
                  y={y}
                  width={Math.max(3, size - 1)}
                  height={heights[track]! - 1}
                  rx="4"
                  stroke="currentColor"
                  strokeWidth="1"
                  fill={paint(p)}
                  className={
                    !p.pattern
                      ? "fill-[color-mix(in_srgb,currentColor_18%,theme(colors.card))]"
                      : undefined
                  }
                />
                {size >= 40 && (
                  <foreignObject x={x + 4} y={y} width={size - 8} height={heights[track]}>
                    <div className="flex h-full flex-col justify-center text-[10.5px] leading-4">
                      <div className="truncate text-[11px] font-semibold">{row.name}</div>
                      {wide && (
                        <>
                          <div className="truncate text-foreground">{row.title}</div>
                          <div className="truncate">
                            {seconds === undefined ? "Running" : shortDuration(seconds)}
                          </div>
                        </>
                      )}
                    </div>
                  </foreignObject>
                )}
              </g>
            );
          })}
          {xNow !== undefined && (
            <>
              <path
                d={`M${Math.max(0, Math.min(width - 40, xNow - 20))} 4q0-4 4-4h32q4 0 4 4v11q0 4-4 4h-32q-4 0-4-4Z`}
                className="fill-primary"
              />
              <text
                x={Math.max(20, Math.min(width - 20, xNow))}
                y="14"
                textAnchor="middle"
                className="fill-primary-foreground text-[11px] font-semibold tabular-nums"
              >
                {time(now!).slice(0, 5)}
              </text>
              <line
                x1={xNow}
                x2={xNow}
                y1="17"
                y2={Math.max(92, height + 28)}
                className="stroke-primary"
                strokeWidth="1"
              />
            </>
          )}
        </svg>
      )}
    </div>
  );
}
