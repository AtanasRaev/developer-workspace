import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { HerdrHistory } from "@devws/contracts/herdr-history";
import { axis, deviceChoice, historyLabels, durations } from "@/components/app/herdr-history-data";
import { shortDuration, overviewTime } from "@/lib/display";
import { CardHeader } from "./card-header";
import { shortHerdrId } from "@/components/app/herdr-format";
import { agentNames } from "@/components/app/herdr-agent-labels";
import { Dot, type Palette } from "./project-paint";
import { TimelineChart, useTimeline, type Timeline } from "./timeline";
import type { SavedDay } from "./activity-reads";
import { useReport } from "./use-report";
import { useHydrated } from "@/components/app/use-hydrated";
import { Icon } from "@/components/ui/icon";
import {
  AgentTrack,
  packAgents,
  AgentStrip,
  Legend,
  currentCounts,
  prepareAgents,
  useTrackWidth,
  type AgentRow,
} from "./agent-tracks";
import { activity, GitHubLane, GitHubDetails, type GitHubResult } from "./github";
import type { Data, available } from "./read";
import { CalendarControl } from "./calendar-control";

type Scale = ReturnType<typeof axis>;
function clock(zone: string, scale: Scale) {
  return (time: string | number, precision: "second" | "minute" = "second") =>
    overviewTime(time, zone, precision, scale.dayMs / 3600000);
}

function useRows(limit: number, keys: string[]) {
  const [expanded, show] = useState(false);
  const [focused, focus] = useState<string>();
  // Expand before React can remove the focused control from the list.
  if (!expanded && focused && keys.indexOf(focused) >= limit) show(true);
  return { limit, expanded, show, focus };
}

const summaryLimit = 5;

function ShowAll({
  count,
  limit,
  expanded,
  show,
  className = "",
  agents = false,
}: {
  count: number;
  limit: number;
  expanded: boolean;
  show: (value: boolean) => void;
  className?: string;
  agents?: boolean;
}) {
  if (count <= limit) return null;
  return (
    <button
      className={
        "min-h-6 w-fit rounded text-xs font-medium text-primary underline-offset-4 hover:underline " +
        className
      }
      type="button"
      data-row="expand"
      aria-expanded={expanded}
      onClick={() => show(!expanded)}
    >
      {expanded ? "Show fewer" : "Show all " + count + (agents ? " agents" : "")}
    </button>
  );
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
      <ShowAll count={children.length} {...{ limit, expanded, show }} />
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
  sessions,
  scale,
  time,
}: {
  history?: HerdrHistory | null;
  sessions: AgentRow[];
  scale: Timeline;
  time: ReturnType<typeof clock>;
}) {
  const ref = useReport();
  const rows = useRows(
    summaryLimit,
    sessions.map((row) => row.key),
  );
  if (!history) return null;
  const { totals, complete, truncated } = history;
  const devices = historyLabels(sessions.map(({ lane }) => deviceChoice(lane.device)));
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
              {sessions.map((row) => {
                const { lane, key } = row;
                return (
                  <li className="grid min-w-0 gap-1 py-1.5 wrap-anywhere" key={key}>
                    <details>
                      <summary data-row={key} className="cursor-pointer text-xs">
                        {lane.profile && lane.profile.name + " · "}
                        {lane.agentType ? agentNames[lane.agentType] : "Agent"} ·{" "}
                        {devices.get(lane.device.id)} · {shortHerdrId(lane.agentSessionId)}
                      </summary>
                      <ul className="text-xs">
                        {row.exact.map(({ start, end, label }, i) => (
                          <li key={i}>
                            {label} · {time(start)} – {time(end)}
                          </li>
                        ))}
                        {lane.marks.map(({ time: at, kind }, i) => (
                          <li key={i}>
                            {kind === "finished" ? "Finished" : "Attention"} · {time(at)}
                          </li>
                        ))}
                      </ul>
                    </details>
                    <AgentStrip row={row} scale={scale} />
                  </li>
                );
              })}
            </Rows>
          )}
        </>
      )}
    </div>
  );
}

function DailyCard({ loading, children }: { loading: boolean; children: ReactNode }) {
  const content = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (loading) return;
    const node = content.current!;
    // Keep the last complete height through all replies for the next day.
    const observer = new ResizeObserver(() => {
      node.style.setProperty("--day-height", node.getBoundingClientRect().height + "px");
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [loading]);
  return (
    <section
      data-slot="card"
      aria-labelledby="daily"
      className="@container min-h-[15.75rem] min-w-0 px-4 pb-2 text-xs"
    >
      <div
        ref={content}
        className={
          "-mx-4 px-4 " +
          (loading ? "@max-[32rem]:h-[var(--day-height)] @max-[32rem]:overflow-auto" : "")
        }
      >
        {children}
      </div>
    </section>
  );
}

export function Daily({
  loading,
  github,
  choices,
  retryGitHub,
  stamp,
  paints,
  date,
  today,
  zone,
  choose,
  saved,
  running,
  history,
  agents,
  workStatus,
  agentStatus,
  base,
  retry,
}: {
  loading: boolean;
  github?: GitHubResult;
  choices: ReturnType<typeof available>;
  retryGitHub: () => void;
  stamp: number;
  paints: Palette;
  date: string;
  today: string;
  zone: string;
  choose: (date: string) => void;
  saved?: SavedDay;
  running?: Data["timer"];
  agents?: Data["agents"];
  history?: HerdrHistory | null;
  workStatus: ReactNode;
  agentStatus: ReactNode;
  base: string;
  retry: () => void;
}) {
  const model = activity(github, choices);
  const timeline = useTimeline(
    date,
    today,
    zone,
    stamp,
    saved,
    history?.detailAvailable ? history.lanes : undefined,
    running,
    model.events.map((row) => row.stamp),
  );
  const scale = timeline.bounds;
  const time = clock(zone, scale);
  const [expanded, expand] = useState(false);
  const [details, show] = useState(false);
  const lanes =
    history?.detailAvailable && !timeline.extended && !timeline.mismatch
      ? (history.lanes ?? [])
      : [];
  const { ref, width } = useTrackWidth();
  const sessions = prepareAgents(
    lanes,
    date === today ? agents : undefined,
    width,
    timeline.fraction,
  );
  const packed = packAgents(sessions);
  const [allFor, showAll] = useState("");
  const all = allFor === date;
  const visible = all ? sessions : sessions.slice(0, summaryLimit);
  const [workFor, showWork] = useState("");
  const allWork = workFor === date;
  const liveCount = Number(!!timeline.live);
  const work = allWork ? timeline.rows : timeline.rows.slice(0, summaryLimit - liveCount);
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
        className="-mx-1 flex min-h-6 items-center gap-2 px-1 focus-visible:-outline-offset-2!"
        aria-expanded={expanded && !!lanes.length}
        disabled={!lanes.length}
        type="button"
        onClick={() => {
          expand(!expanded);
          showAll("");
        }}
      >
        <Icon name="bot" className="size-3.5" /> AI agents{" "}
        {lanes.length > 0 && (
          <Icon name="down" className={"size-3.5 " + (expanded ? "rotate-180" : "")} />
        )}
      </button>
    </h3>
  );
  return (
    <DailyCard loading={loading}>
      <div className="-mx-4">
        <CardHeader id="daily" title="Daily activity">
          <CalendarControl value={date} max={today} unit="day" choose={choose} />
        </CardHeader>
      </div>
      {timeline.live && (
        <p className="sr-only">
          {timeline.live.name} · {timeline.live.title} · Running
        </p>
      )}
      {timeline.mismatch && (
        <p>
          The chart is hidden because your browser and the server use different rules for this day’s
          clock change.
        </p>
      )}
      <div className="grid min-w-0 grid-cols-1 items-center @min-[32rem]:grid-cols-[clamp(8.25rem,11cqw,10rem)_minmax(0,1fr)] @min-[32rem]:pr-4">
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
          <div
            className={
              timeline.live
                ? "text-muted-foreground"
                : "text-muted-foreground @max-[32rem]:my-2 @min-[32rem]:absolute @min-[32rem]:inset-x-0 @min-[32rem]:top-8"
            }
          >
            {workStatus ??
              (!timeline.live && saved && !saved.rows.length && <p>No saved work on this day.</p>)}
          </div>
          <ul
            aria-label={timeline.live ? "Work intervals" : "Saved work"}
            className="my-2 grid min-w-0 content-start gap-1 empty:hidden @min-[32rem]:hidden"
          >
            {timeline.live && (
              <li className="flex min-w-0 items-center gap-2 rounded bg-muted p-2">
                <span>
                  <Dot
                    tone={paints.get(timeline.live.project.id)!.tone}
                    project={paints.get(timeline.live.project.id)}
                  />
                </span>
                <div className="min-w-0 flex-1">
                  <strong className="block truncate">{timeline.live.name}</strong>
                  <span className="block truncate">{timeline.live.title}</span>
                </div>
                Running
              </li>
            )}
            {work.map((row) => (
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
          <ShowAll
            className="@min-[32rem]:hidden"
            count={timeline.rows.length + liveCount}
            limit={summaryLimit}
            expanded={allWork}
            show={(value) => showWork(value ? date : "")}
          />
        </div>
        <div className="flex items-center justify-between @min-[32rem]:block">
          {agentTitleRow}
          {counts && (
            <span className="text-[0.6875rem] text-muted-foreground @min-[32rem]:relative @min-[32rem]:-top-1">
              {counts}
            </span>
          )}
        </div>
        <div
          ref={ref}
          className="relative grid min-h-6 min-w-0 grid-cols-1 items-center text-muted-foreground @min-[32rem]:min-h-10 [&>p]:p-0"
        >
          {agentMessage}
          {sessions.length > 0 && (
            <>
              <div className="@max-[32rem]:hidden">
                <AgentTrack tracks={packed} time={time} />
              </div>
              <ul
                aria-label="Agent sessions"
                className="my-1 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] content-start gap-1 @min-[32rem]:hidden"
              >
                {visible.map(({ key, name, pieces, lane }) => (
                  <li
                    key={key}
                    className="col-span-3 grid grid-cols-subgrid items-baseline gap-y-1"
                  >
                    <strong className="truncate text-foreground" title={name}>
                      {name}
                    </strong>
                    {pieces.length ? (
                      pieces.map(({ start, end, label }, i) => (
                        <div className="contents" key={i}>
                          <span className="col-start-2">{label}</span>
                          <span className="text-right tabular-nums">
                            {time(start, "minute")} – {time(end, "minute")}
                          </span>
                        </div>
                      ))
                    ) : (
                      <span className="col-span-2">See event details</span>
                    )}
                    {expanded && (
                      <span className="col-span-3 truncate border-b pb-1">
                        {lane.projects?.map((p) => p.name).join(", ") || lane.device.name}
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </>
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
          visible.map((row) => (
            <div key={row.key} className="hidden @min-[32rem]:contents">
              <div className="h-10 min-w-0 border-t px-2 pt-1 text-[0.6875rem]">
                <strong className="block truncate">{row.name}</strong>
                <span className="block truncate text-muted-foreground">
                  {row.lane.projects?.map((p) => p.name).join(", ") || row.lane.device.name}
                </span>
              </div>
              <div className="min-w-0 border-t">
                {row.pieces.length ? (
                  <AgentTrack tracks={[{ session: row, row: 0 }]} time={time} />
                ) : (
                  <span>See event details</span>
                )}
              </div>
            </div>
          ))}
        <ShowAll
          className={expanded ? "col-span-full" : "@min-[32rem]:hidden"}
          agents
          count={sessions.length}
          limit={summaryLimit}
          expanded={all}
          show={(value) => showAll(value ? date : "")}
        />
        <GitHubLane
          model={model}
          connect={
            base + "/projects" + (choices.length === 1 ? "/" + choices[0]!.id + "/github" : "")
          }
          time={time}
          width={width}
          fraction={timeline.fraction}
          now={timeline.mismatch ? undefined : now}
          retry={retryGitHub}
          open={() => show(true)}
        />
      </div>
      {missing && (
        <p>
          Some intervals are unavailable.{" "}
          <button type="button" className="min-h-6 underline" onClick={retry}>
            Try again
          </button>
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-1 text-[0.6875rem] text-muted-foreground">
        {!expanded && packed.length < sessions.length ? (
          <button
            type="button"
            className="hidden min-h-6 hover:underline @min-[32rem]:block"
            onClick={() => {
              expand(true);
              showAll(date);
            }}
          >
            Show all {sessions.length} agents
          </button>
        ) : (
          <span className="hidden max-w-28 truncate @min-[46rem]:block" title={zone}>
            {zone}
          </span>
        )}
        <Legend details={details} thin={sessions.some((row) => row.pieces.some((p) => p.thin))} />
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
          <p>
            {zone}
            {!timeline.mismatch && " · " + scale.dayMs / 3600000 + " hours"}
          </p>
          {details && <GitHubDetails model={model} time={time} />}
          <Saved key={"work-" + date} day={saved} {...{ base, timeline, paints, time }} />
          <p className="text-xs text-muted-foreground">
            Agent time is separate from your work. Blank areas have no observations.
          </p>
          <Observations
            key={"agents-" + date}
            history={history}
            sessions={sessions}
            scale={timeline}
            time={time}
          />
        </div>
      </div>
    </DailyCard>
  );
}
