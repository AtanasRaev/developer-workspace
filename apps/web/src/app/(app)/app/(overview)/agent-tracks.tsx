import { useEffect, useRef, useState } from "react";
import type { HistoryLane } from "@devws/contracts/herdr-history";
import type { Data } from "./read";
import { agentNames } from "@/components/app/herdr-agent-labels";
import { durations } from "@/components/app/history-labels";
import { color } from "./activity-data";
import { GitHubKey } from "./github";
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

const waiting =
  "text-warning bg-[repeating-linear-gradient(125deg,currentColor_0_3px,transparent_3px_6px)]";
const gap = "border border-dashed border-muted-foreground";

export function useTrackWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, resize] = useState(0);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => resize(entry!.contentRect.width));
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return { ref, width };
}

export function prepareAgents(
  lanes: HistoryLane[],
  agents: Data["agents"] | undefined,
  width: number,
  fraction: Timeline["fraction"],
) {
  const x = (iso: string) => fraction(Date.parse(iso)) * width;
  return lanes
    .map((lane) => {
      const device = agents?.devices.find((d) => d.id === lane.device.id);
      // Durable sessions have no stream ID. Other sessions belong to one stream.
      const active =
        device?.coverage === "current" &&
        (lane.streamId === null || lane.streamId === device.streamId) &&
        device.readings.some(
          (r) =>
            r.agentSessionId === lane.agentSessionId &&
            r.agentType === lane.agentType &&
            (r.status === "working" || r.status === "blocked"),
        );
      const key = [lane.device.id, lane.streamId, lane.agentSessionId, lane.agentType].join("/");
      const project = lane.projects?.length === 1 ? lane.projects[0] : undefined;
      const tone = project ? color(project) : "text-muted-foreground";
      const name = [agentNames[lane.agentType] || "Agent", lane.profile?.name]
        .filter(Boolean)
        .join(" · ");
      let last = lane.marks.reduce((end, mark) => Math.max(end, Date.parse(mark.time)), 0);
      const exact = lane.intervals.map(({ start, end, state }) => {
        last = Math.max(last, Date.parse(end));
        const size = x(end) - x(start);
        const thin = state === "idle" || state === "done";
        const style =
          state === "waiting"
            ? waiting
            : state === "noData"
              ? gap
              : thin
                ? "bg-muted-foreground/70"
                : "bg-current " + tone;
        const label = state === "waiting" ? "Waiting" : durations.find(([s]) => s === state)![1];
        const left = Math.min(width - 3, x(start));
        return {
          start,
          end,
          state,
          thin,
          style,
          label,
          left,
          size: Math.max(3, x(end) - left),
          visible: state !== "noData" || size >= 12,
        };
      });
      const pieces = exact.filter((p) => p.visible);
      return { key, lane, name, project, active, last, exact, pieces };
    })
    .sort((a, b) => Number(b.active) - Number(a.active) || b.last - a.last);
}
export type AgentRow = ReturnType<typeof prepareAgents>[number];

export function Legend({ thin, details }: { thin: boolean; details: boolean }) {
  return (
    <div
      data-key=""
      className={
        "flex-wrap items-center justify-center gap-1 text-[0.6875rem] text-muted-foreground @min-[42rem]:flex @min-[46rem]:gap-2 @min-[48rem]:gap-3 @max-[46rem]:[&>span]:gap-0.5 " +
        (details ? "flex" : "hidden")
      }
    >
      <span className="flex items-center gap-1">
        <i className={"h-2.5 w-5 rounded-sm " + waiting} /> Waiting
      </span>
      <span className="flex items-center gap-1">
        <i className={"h-2.5 w-5 rounded-sm " + gap} /> No observations
      </span>
      {thin && (
        <span className="flex items-center gap-1">
          <i className="h-[3px] w-5 rounded bg-muted-foreground/70" /> Idle or finished
        </span>
      )}
      <GitHubKey />
    </div>
  );
}

export function packAgents(rows: AgentRow[]) {
  // Assign complete sessions, including their gaps. Keep live work ahead of idle time.
  const priority = (row: AgentRow) =>
    row.active ? 0 : row.pieces.some((p) => p.state === "working" || p.state === "waiting") ? 1 : 2;
  const tracks: { left: number; right: number }[][] = [];
  const placed = [];
  for (const session of [...rows].sort((a, b) => priority(a) - priority(b))) {
    const { pieces } = session;
    if (!pieces.length) continue;
    const left = pieces[0]!.left;
    const right = pieces.reduce((end, p) => Math.max(end, p.left + p.size), left);
    let row = tracks.findIndex((track) =>
      track.every((span) => span.right <= left || span.left >= right),
    );
    if (row < 0) {
      if (tracks.length === 3) continue;
      row = tracks.length;
      tracks.push([]);
    }
    tracks[row]!.push({ left, right });
    placed.push({ session, row });
  }
  return placed;
}
export function AgentTrack({
  tracks,
  time,
}: {
  tracks: ReturnType<typeof packAgents>;
  time: (value: string) => string;
}) {
  const bars = tracks.map(({ row, session: { key, pieces, name, project } }) => {
    return (
      <div key={key} className="contents">
        {pieces.map((p, i) => (
          <span
            key={i}
            title={[name, project?.name, p.label, time(p.start) + " – " + time(p.end)]
              .filter(Boolean)
              .join(" · ")}
            className={"absolute rounded-[3px] " + p.style}
            style={{
              top: row * 14 + (p.thin ? 3.5 : 0),
              left: p.left,
              width: p.size,
              height: p.thin ? 3 : 10,
            }}
          />
        ))}
      </div>
    );
  });
  return (
    <div role="group" aria-label="Agent intervals" className="grid h-10 min-w-0 items-center">
      <div
        className="relative"
        style={{ height: 10 + Math.max(0, ...tracks.map((t) => t.row)) * 14 }}
      >
        {bars}
      </div>
    </div>
  );
}

export function AgentStrip({ row, scale }: { row: AgentRow; scale: Timeline }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 10000 24"
      preserveAspectRatio="none"
      className="h-6 w-full rounded bg-muted"
    >
      <path
        d={scale.grid}
        className="stroke-border"
        strokeDasharray="3 3"
        vectorEffect="non-scaling-stroke"
      />
      {row.pieces.map(({ start, end, style, state, thin }, i) => {
        const left = scale.position(start);
        const right = scale.position(end);
        const missing = state === "noData";
        return (
          <path
            key={i}
            d={
              missing
                ? "M" + left + " 7H" + right + "V17H" + left + "Z"
                : "M" + left + " 12H" + right
            }
            fill="none"
            stroke="currentColor"
            className={missing || thin ? "text-muted-foreground" : style}
            strokeWidth={missing ? 1 : thin ? 3 : 10}
            strokeLinecap={missing || state === "waiting" ? "butt" : "square"}
            strokeDasharray={missing || state === "waiting" ? "3 3" : undefined}
            vectorEffect="non-scaling-stroke"
          />
        );
      })}
      {row.lane.marks.map(({ time, kind }, i) => (
        <path
          key={i}
          d={"M" + scale.position(time) + (kind === "finished" ? " 0" : " 14") + "v10"}
          stroke="currentColor"
          strokeWidth="3"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}
