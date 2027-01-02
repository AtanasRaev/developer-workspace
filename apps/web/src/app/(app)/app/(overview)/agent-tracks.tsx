import { useEffect, useRef, useState } from "react";
import type { HistoryLane } from "@devws/contracts/herdr-history";
import type { Data } from "./read";
import { agentNames } from "@/components/app/herdr-agent-labels";
import { durations } from "@/components/app/history-labels";
import { color } from "./activity-data";
import type { Timeline } from "./timeline";

export function currentCounts(agents?: Data["agents"]) {
  if (!agents || agents.devicesTruncated || agents.devices.some((d) => d.readingsTruncated)) return;
  const readings = agents.devices.flatMap((d) => (d.coverage === "current" ? d.readings : []));
  const running = readings.filter((r) => r.status === "working").length;
  const waiting = readings.filter((r) => r.status === "blocked").length;
  return [running && running + " running", waiting && waiting + " waiting"]
    .filter(Boolean)
    .join(" · ");
}

export function agentTitle(lane: HistoryLane) {
  return [agentNames[lane.agentType] || "Agent", lane.profile?.name].filter(Boolean).join(" · ");
}

const waiting =
  "text-warning bg-[repeating-linear-gradient(125deg,currentColor_0_3px,transparent_3px_6px)]";
const gap = "border border-dashed border-muted-foreground";

export function Legend() {
  return (
    <div className="flex flex-wrap items-center justify-center gap-3 text-[0.6875rem] text-muted-foreground">
      <span className="flex items-center gap-1">
        <i className={"h-2.5 w-5 rounded-sm " + waiting} /> Waiting
      </span>
      <span className="flex items-center gap-1">
        <i className={"h-2.5 w-5 rounded-sm " + gap} /> No observations
      </span>
    </div>
  );
}

export function AgentTrack({
  lanes,
  timeline,
  time,
  single = false,
}: {
  lanes: HistoryLane[];
  timeline: Timeline;
  time: (value: string) => string;
  single?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => resize(entry!.contentRect.width));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  const x = (iso: string) => timeline.fraction(Date.parse(iso)) * width;
  const ends: number[] = [];
  const spans = lanes
    .flatMap((lane) => {
      const project = lane.projects?.length === 1 ? lane.projects[0] : undefined;
      const tone = project ? color(project) : "text-primary";
      return lane.intervals.map(({ start, end, state }) => {
        const left = Math.min(width - 3, x(start));
        const size = Math.max(3, x(end) - left);
        const style =
          state === "waiting"
            ? waiting
            : state === "noData"
              ? gap
              : state === "idle"
                ? "bg-muted-foreground/60"
                : state === "done"
                  ? "bg-success"
                  : "bg-current " + tone;
        const label = state === "waiting" ? "Waiting" : durations.find(([s]) => s === state)![1];
        return {
          left,
          size,
          style,
          title: [agentTitle(lane), project?.name, label, time(start) + " – " + time(end)]
            .filter(Boolean)
            .join(" · "),
        };
      });
    })
    .sort((a, b) => a.left - b.left);
  // Reserve the visible width, even for an observation shorter than one pixel.
  const bars = spans.map(({ left, size, style, title }, i) => {
    let row = ends.findIndex((end) => end <= left);
    if (row < 0) row = ends.length;
    ends[row] = left + size;
    return (
      <span
        key={i}
        title={title}
        className={"absolute h-2.5 rounded-[3px] " + style}
        style={{ top: row * 14, left, width: size }}
      />
    );
  });
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Agent intervals"
      tabIndex={ends.length > (single ? 2 : 3) ? 0 : undefined}
      className={"grid min-w-0 items-center overflow-y-auto " + (single ? "h-10" : "h-12")}
    >
      {width > 0 && (
        <div className="relative" style={{ height: Math.max(10, ends.length * 14 - 4) }}>
          {bars}
        </div>
      )}
    </div>
  );
}
