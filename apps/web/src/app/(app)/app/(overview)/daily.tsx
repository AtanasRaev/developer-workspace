import { useState, type ReactNode } from "react";
import type { HerdrHistory, HistoryLane } from "@devws/contracts/herdr-history";
import {
  axis,
  deviceChoice,
  historyLabels,
  strip,
  durations,
} from "@/components/app/herdr-history-data";
import { LaneChart } from "@/components/app/history-charts";
import { shortDuration, shortTime } from "@/lib/display";
import { CardHeader } from "./card-header";
import { shortHerdrId } from "@/components/app/herdr-format";
import { agentNames } from "@/components/app/herdr-agent-labels";
import { Dot, type Palette } from "./project-paint";
import { TimelineChart, useTimeline, type Timeline } from "./timeline";
import type { SavedDay } from "./activity-reads";
import { useReport } from "./use-report";
import { useHydrated } from "@/components/app/use-hydrated";
import { Icon } from "@/components/ui/icon";
import { AgentTrack, Legend, currentCounts, agentTitle } from "./agent-tracks";
import type { Data } from "./read";
import { CalendarControl } from "./calendar-control";

type Scale = ReturnType<typeof axis>;
function clock(zone: string, scale: Scale) {
  return (time: string | number) =>
    shortTime(time, zone, scale.dayMs === 86400000 ? "second" : "offset");
}

function laneKey(lane: HistoryLane) {
  return [lane.device.id, lane.streamId, lane.agentSessionId].join("/");
}

function useRows(limit: number, keys: string[]) {
  const [expanded, show] = useState(false);
  const [focused, focus] = useState<string>();
  // Expand before React can remove the focused control from the list.
  if (!expanded && focused && keys.indexOf(focused) >= limit) show(true);
  return { limit, expanded, show, focus };
}

function Rows({
  children,
  limit,
  expanded,
  show,
  focus,
}: ReturnType<typeof useRows> & { children: ReactNode[] }) {
  return (
    <>
      <ul
        className="grid min-w-0 divide-y"
        onFocus={(event) => focus(event.target.dataset.row)}
        onBlur={() => focus(undefined)}
      >
        {expanded ? children : children.slice(0, limit)}
      </ul>
      {children.length > limit && (
        <button
          className="w-fit rounded text-xs font-medium text-primary underline-offset-4 hover:underline"
          type="button"
          data-row="expand"
          aria-expanded={expanded}
          onClick={() => show(!expanded)}
        >
          {expanded ? "Show fewer" : "Show all " + children.length}
        </button>
      )}
    </>
  );
}

function Saved({
  day,
  base,
  timeline,
  time,
  paints,
}: {
  day?: SavedDay;
  base: string;
  timeline: Timeline;
  time: ReturnType<typeof clock>;
  paints: Palette;
}) {
  const ref = useReport();
  const rows = useRows(
    6,
    timeline.rows.map(({ item }) => item.kind + "/" + item.id),
  );
  if (!day) return null;
  if (!day.rows.length) return <p>No saved work on this day.</p>;
  return (
    <div className="contents" ref={ref}>
      <p className="text-xs text-muted-foreground">
        Saved work · {shortDuration(day.seconds, "exact")}
      </p>
      <Rows {...rows}>
        {timeline.rows.map(({ item, name, title, intervals, cut }) => {
          const { id, kind, project, inRangeSeconds } = item;
          const p = paints.get(project.id)!;
          return (
            <li key={id} className="min-w-0">
              <a
                data-row={kind + "/" + id}
                href={
                  base +
                  "/projects/" +
                  project.id +
                  (kind === "session" ? "/sessions/" : "/time-entries/") +
                  id
                }
                className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-baseline gap-x-2 rounded py-1.5 text-xs hover:bg-muted/40 hover:underline"
              >
                <Dot tone={p.tone} project={p} />
                <span className="wrap-anywhere">
                  <strong className="font-medium">{name}</strong> · {title}
                </span>
                <span className="font-medium tabular-nums">
                  {shortDuration(inRangeSeconds, "exact")}
                </span>
                {!timeline.mismatch && (
                  <span className="col-span-2 col-start-2 text-muted-foreground tabular-nums">
                    {intervals.length
                      ? intervals
                          .map(({ start, end }) => time(start) + " – " + time(end))
                          .join(" · ") + (intervals.length > 1 ? " · Gaps are pauses." : "")
                      : "Only the total is shown because the intervals are unavailable."}
                    {cut && " Work crosses midnight. Only this day is included."}
                  </span>
                )}
              </a>
            </li>
          );
        })}
      </Rows>
    </div>
  );
}

function Observations({
  history,
  scale,
  time,
}: {
  history?: HerdrHistory | null;
  scale: Timeline;
  time: ReturnType<typeof clock>;
}) {
  const ref = useReport();
  const rows = useRows(5, history?.lanes?.map(laneKey) ?? []);
  if (!history) return null;
  const { totals, lanes = [], complete, truncated } = history;
  const devices = historyLabels(lanes.map((lane) => deviceChoice(lane.device)));
  const label = (key: string, name: string) => (key === "waiting" ? "Waiting" : name);
  const available = history.detailAvailable && !scale.extended;
  return (
    <div className="contents" ref={ref}>
      {!complete && <p>Some agent data is missing. The totals may be low.</p>}
      {truncated && <p>The history reached a limit. Some sessions may be missing.</p>}
      {!history.days[0]?.observed && complete ? (
        <p className="text-muted-foreground">No observations</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {durations.map(([key, name, tone]) => (
              <span key={key} className={key === "noData" ? "text-muted-foreground" : tone}>
                {label(key, name)} ·{" "}
                {!complete && !totals[`${key}Ms`]
                  ? "Unknown"
                  : shortDuration(totals[`${key}Ms`] / 1000, "exact")}
              </span>
            ))}
          </div>
          {scale.mismatch ? null : !available ? (
            <p>
              Only totals are shown because{" "}
              {scale.extended
                ? "the saved day has different time zone limits."
                : "exact observations are unavailable for this day."}
            </p>
          ) : (
            <Rows {...rows}>
              {lanes.map((lane) => (
                <li className="grid min-w-0 gap-1 py-1.5 wrap-anywhere" key={laneKey(lane)}>
                  <details>
                    <summary data-row={laneKey(lane)} className="cursor-pointer text-xs">
                      {lane.profile && lane.profile.name + " · "}
                      {lane.agentType ? agentNames[lane.agentType] : "Agent"} ·{" "}
                      {devices.get(lane.device.id)} · {shortHerdrId(lane.agentSessionId)}
                    </summary>
                    <ul className="text-xs">
                      {lane.intervals.map(({ start, end, state }, i) => (
                        <li key={i}>
                          {label(state, durations.find(([s]) => s === state)![1])} · {time(start)} –{" "}
                          {time(end)}
                        </li>
                      ))}
                      {lane.marks.map(({ time: at, kind }, i) => (
                        <li key={i}>
                          {kind === "finished" ? "Finished" : "Attention"} · {time(at)}
                        </li>
                      ))}
                    </ul>
                  </details>
                  <LaneChart grid={scale.grid} paths={strip(lane, scale.position).paths} />
                </li>
              ))}
            </Rows>
          )}
        </>
      )}
    </div>
  );
}

export function Daily({
  paints,
  date,
  today,
  zone,
  choose,
  saved,
  history,
  agents,
  workStatus,
  agentStatus,
  base,
  retry,
}: {
  paints: Palette;
  date: string;
  today: string;
  zone: string;
  choose: (date: string) => void;
  saved?: SavedDay;
  agents?: Data["agents"];
  history?: HerdrHistory | null;
  workStatus: ReactNode;
  agentStatus: ReactNode;
  base: string;
  retry: () => void;
}) {
  const timeline = useTimeline(
    date,
    today,
    zone,
    saved,
    history?.detailAvailable ? history.lanes : undefined,
  );
  const scale = timeline.bounds;
  const time = clock(zone, scale);
  const [expanded, expand] = useState(false);
  const [details, show] = useState(false);
  const lanes =
    history?.detailAvailable && !timeline.extended && !timeline.mismatch
      ? (history.lanes ?? [])
      : [];
  const observed = history?.days[0]?.observed;
  const counts = date === today && observed && currentCounts(agents);
  const missing = saved?.rows.some((row) => !row.spans);
  const ready = useHydrated();
  const now = ready ? timeline.now : undefined;
  const agentMessage =
    agentStatus ??
    (history === null ? (
      "Agent history is available for the last 13 months."
    ) : !history?.complete || history.truncated ? (
      "Some agent data is missing."
    ) : !observed ? (
      agents && !agents.devices.length && date === today ? (
        <a href={base + "/herdr-devices"} className="w-fit underline">
          Enroll a Herdr device
        </a>
      ) : (
        "No observations"
      )
    ) : !lanes.length ? (
      "Only totals are available."
    ) : undefined);
  const workTitle = (
    <h3 className="flex items-center gap-2 font-semibold">
      {!timeline.mismatch && <Icon name="person" className="size-3.5" />} You
    </h3>
  );
  const agentTitleRow = (
    <h3 className="font-semibold">
      <button
        className="flex min-h-6 items-center gap-2"
        aria-expanded={expanded && !!lanes.length}
        disabled={!lanes.length}
        type="button"
        onClick={() => expand(!expanded)}
      >
        <Icon name="bot" className="size-3.5" /> AI agents{" "}
        {lanes.length > 0 && (
          <Icon name="down" className={"size-3.5 " + (expanded ? "rotate-180" : "")} />
        )}
      </button>
    </h3>
  );
  return (
    <section
      data-slot="card"
      aria-labelledby="daily"
      className="@container min-h-[15.75rem] min-w-0 px-4 pb-2 text-xs"
    >
      <div className="-mx-4">
        <CardHeader id="daily" title="Daily activity">
          <CalendarControl value={date} max={today} unit="day" choose={choose} />
        </CardHeader>
      </div>
      {timeline.mismatch && (
        <p>
          The chart is hidden because your browser and the server use different rules for this day’s
          clock change.
        </p>
      )}
      <div className="grid min-w-0 grid-cols-1 items-center @min-[32rem]:grid-cols-[clamp(7.625rem,11cqw,10rem)_minmax(0,1fr)] @min-[32rem]:pr-4">
        <div className="flex items-center justify-between @min-[32rem]:block @min-[32rem]:pt-6">
          {workTitle}
          {saved && (
            <span className="text-[0.6875rem] text-muted-foreground">
              {shortDuration(saved.seconds)}
            </span>
          )}
        </div>
        <div className="relative min-w-0 @min-[32rem]:h-[5.75rem]">
          {!timeline.mismatch && (
            <div className={details ? "" : "@max-[32rem]:hidden"}>
              <TimelineChart {...{ timeline, paints, time }} />
            </div>
          )}
          <div className="absolute inset-x-0 top-2 text-muted-foreground @min-[32rem]:top-8">
            {workStatus ?? (saved && !saved.rows.length && <p>No saved work on this day.</p>)}
          </div>
          <ul
            aria-label="Saved work"
            tabIndex={timeline.rows.length > 4 ? 0 : undefined}
            className="my-2 grid h-[12.75rem] min-w-0 content-start gap-1 overflow-y-auto @min-[32rem]:hidden"
          >
            {timeline.rows.map((row) => (
              <li
                key={row.item.id}
                className="flex min-w-0 items-center gap-2 rounded bg-muted p-2"
              >
                <span>
                  <Dot
                    tone={paints.get(row.item.project.id)!.tone}
                    project={paints.get(row.item.project.id)}
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <strong className="block truncate">{row.name}</strong>
                  <span className="block truncate">{row.title}</span>
                </div>
                {shortDuration(row.item.inRangeSeconds)}
              </li>
            ))}
          </ul>
        </div>
        <div className="flex items-center justify-between @min-[32rem]:block">
          {agentTitleRow}
          {counts && <span className="text-[0.6875rem] text-muted-foreground">{counts}</span>}
        </div>
        <div className="relative grid min-h-12 min-w-0 items-center text-muted-foreground @max-[32rem]:min-h-26 [&>p]:p-0">
          {agentMessage}
          {lanes.length > 0 && (
            <div className={details ? "" : "@max-[32rem]:hidden"}>
              <AgentTrack {...{ lanes, timeline, time }} />
            </div>
          )}
          {lanes.length > 0 && (
            <ul
              aria-label="Agent sessions"
              className="my-1 grid h-24 content-start gap-1 overflow-y-auto @min-[32rem]:hidden"
              tabIndex={0}
            >
              {lanes.flatMap((lane) =>
                lane.intervals.map(({ start, end, state }, i) => (
                  <li key={laneKey(lane) + "/" + i} className="flex min-w-0 justify-between gap-1">
                    <strong className="truncate">{agentTitle(lane)}</strong>
                    <span>
                      {state === "waiting" ? "Waiting" : durations.find(([s]) => s === state)![1]}
                    </span>
                    <span className="shrink-0">
                      {time(start).slice(0, 5)} – {time(end).slice(0, 5)}
                    </span>
                  </li>
                )),
              )}
            </ul>
          )}
          {!timeline.mismatch && now !== undefined && (
            <i
              aria-hidden="true"
              className="pointer-events-none absolute top-0 hidden h-full border-l border-primary @min-[32rem]:block"
              style={{ left: timeline.fraction(now) * 100 + "%" }}
            />
          )}
        </div>
        {expanded &&
          lanes.map((lane) => (
            <div key={laneKey(lane)} className="contents">
              <div className="min-w-0 border-t px-2 text-[0.6875rem] @min-[32rem]:h-10 @min-[32rem]:pt-1">
                <strong className="block truncate">{agentTitle(lane)}</strong>
                <span className="block truncate text-muted-foreground">
                  {lane.projects?.map((p) => p.name).join(", ") || lane.device.name}
                </span>
              </div>
              <div className="min-w-0 border-t">
                {lane.intervals.length ? (
                  <AgentTrack lanes={[lane]} {...{ timeline, time }} single />
                ) : (
                  <span>See event details</span>
                )}
              </div>
            </div>
          ))}
      </div>
      {missing && (
        <p>
          Some intervals are unavailable.{" "}
          <button type="button" className="underline" onClick={retry}>
            Try again
          </button>
        </p>
      )}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-2 text-[0.6875rem] text-muted-foreground">
        <span>{zone}</span>
        <Legend />
        <button
          type="button"
          disabled={!ready}
          aria-expanded={details}
          onClick={() => show(!details)}
          className="min-h-6 hover:underline"
        >
          {details ? "Hide details" : "Show details"}
        </button>
      </div>
      <div hidden={!details}>
        <div className="mt-2 grid grid-cols-1 gap-2 border-t pt-2">
          {!timeline.mismatch && (
            <p>
              {zone} · {scale.dayMs / 3600000} hours
            </p>
          )}
          <Saved key={"work-" + date} day={saved} {...{ base, timeline, paints, time }} />
          <p className="text-xs text-muted-foreground">
            Agent time is separate from your work. Blank areas have no observations.
          </p>
          <Observations key={"agents-" + date} history={history} scale={timeline} time={time} />
        </div>
      </div>
    </section>
  );
}
