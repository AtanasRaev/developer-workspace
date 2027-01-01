import { useState, type ReactNode } from "react";
import type { HerdrHistory, HistoryLane } from "@devws/contracts/herdr-history";
import {
  axis,
  deviceChoice,
  formatFigure,
  historyLabels,
  strip,
  durations,
} from "@/components/app/herdr-history-data";
import { LaneChart } from "@/components/app/history-charts";
import { duration } from "@/components/app/time-entries/duration";
import { shortHerdrId } from "@/components/app/herdr-format";
import { agentNames } from "@/components/app/herdr-agent-labels";
import { Dot, type Palette } from "./project-paint";
import { TimelineChart, useTimeline, type Timeline } from "./timeline";
import type { SavedDay } from "./activity-reads";
import { useReport } from "./use-report";
import { CalendarControl } from "./calendar-control";

type Scale = ReturnType<typeof axis>;
function clock(zone: string, scale: Scale) {
  const format = new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: scale.dayMs !== 86400000 ? "shortOffset" : undefined,
  });
  return (time: string | number) => format.format(new Date(time));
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
      <p className="text-xs text-muted-foreground">Saved work · {duration(day.seconds)}</p>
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
                <span className="font-medium tabular-nums">{duration(inRangeSeconds)}</span>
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
                {label(key, name)} · {formatFigure(totals, `${key}Ms`, !complete)}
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
  return (
    <section
      data-slot="card"
      aria-labelledby="daily"
      className="@container min-w-0 rounded-xl border bg-card p-4 shadow-sm"
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="daily" className="text-base font-semibold">
          Daily activity
        </h2>
        <CalendarControl value={date} max={today} unit="day" choose={choose} />
      </header>
      <p className="my-2 text-xs text-muted-foreground">
        {zone}
        {timeline.mismatch
          ? " · The chart is hidden because your browser and the server use different rules for this day’s clock change."
          : " · " + scale.dayMs / 3600000 + " hours"}
      </p>
      <div className="mt-2 grid grid-cols-1 gap-2">
        <h3 className="font-semibold">You</h3>
        {!timeline.mismatch && <TimelineChart {...{ timeline, paints, time }} />}
        {workStatus}
        <Saved key={"work-" + date} day={saved} {...{ base, timeline, paints, time }} />
        {saved?.rows.some((row) => !row.spans) && (
          <button type="button" className="w-fit underline" onClick={retry}>
            Try again
          </button>
        )}
        <h3 className="border-t pt-3 font-semibold">AI agents</h3>
        <p className="text-xs text-muted-foreground">
          Agent time is separate from your work. Blank areas have no observations.
        </p>
        {agentStatus}
        {history === null && <p>Agent history is available for the last 13 months.</p>}
        <Observations key={"agents-" + date} history={history} scale={timeline} time={time} />
      </div>
    </section>
  );
}
