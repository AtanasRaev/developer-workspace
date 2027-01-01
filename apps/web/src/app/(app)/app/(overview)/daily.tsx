import type { ReactNode } from "react";
import type { HerdrHistory } from "@devws/contracts/herdr-history";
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
import { clip, color } from "./activity-data";
import type { SavedDay } from "./activity-reads";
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
function Saved({
  day,
  base,
  scale,
  time,
}: {
  day: SavedDay;
  base: string;
  scale: Scale;
  time: ReturnType<typeof clock>;
}) {
  const labels = historyLabels(day.rows.map(({ item }) => item.project));
  if (!day.rows.length) return <p>No saved work on this day.</p>;
  return (
    <>
      <p className="text-xs text-muted-foreground">Saved work · {duration(day.seconds)}</p>
      <ul className="max-h-52 divide-y overflow-auto px-1">
        {day.rows.map(({ item, spans }) => {
          const { id, kind, project, description, task, inRangeSeconds } = item;
          const intervals = clip(spans ?? [], scale);
          const cut =
            Date.parse(item.startedAt) < scale.start || Date.parse(item.endedAt) > scale.end;
          return (
            <li key={id}>
              <a
                href={
                  base +
                  "/projects/" +
                  project.id +
                  (kind === "session" ? "/sessions/" : "/time-entries/") +
                  id
                }
                className="block rounded py-1.5 hover:bg-muted/40 hover:underline"
              >
                <span className="flex flex-wrap justify-between gap-x-3 font-medium">
                  <span
                    className="line-clamp-2 min-w-0 flex-1"
                    title={labels.get(project.id) + " · " + (task?.title || description || kind)}
                  >
                    <span className={color(project)}>{labels.get(project.id)}</span> ·{" "}
                    {task?.title ||
                      description ||
                      (kind === "session" ? "Timer session" : "Time entry")}
                  </span>
                  <span className="tabular-nums">{duration(inRangeSeconds)}</span>
                </span>
                {intervals.length ? (
                  <>
                    <svg
                      aria-hidden="true"
                      viewBox="0 0 10000 12"
                      preserveAspectRatio="none"
                      className={"my-1 h-3 w-full rounded-sm bg-muted " + color(project)}
                    >
                      {intervals.map(({ start, end }) => (
                        <rect
                          key={start}
                          x={scale.position(start)}
                          width={+scale.position(end) - +scale.position(start)}
                          height="12"
                          stroke="currentColor"
                          vectorEffect="non-scaling-stroke"
                          fill="currentColor"
                        />
                      ))}
                    </svg>
                    <span className="text-xs text-muted-foreground">
                      {intervals
                        .map(({ start, end }) => time(start) + " – " + time(end))
                        .join(" · ")}
                      {intervals.length > 1 && " · Gaps are pauses."}
                    </span>
                  </>
                ) : (
                  <span>Only the total is shown because the intervals are unavailable.</span>
                )}
                {cut && (
                  <span className="block text-xs">
                    Work crosses midnight. Only this day is included.
                  </span>
                )}
              </a>
            </li>
          );
        })}
      </ul>
    </>
  );
}

function Observations({
  history,
  scale,
  time,
}: {
  history: HerdrHistory;
  scale: Scale;
  time: ReturnType<typeof clock>;
}) {
  const { totals, lanes = [], complete, truncated } = history;
  const devices = historyLabels(lanes.map((lane) => deviceChoice(lane.device)));
  const label = (key: string, name: string) => (key === "waiting" ? "Waiting" : name);
  const available = history.detailAvailable && !scale.extended;
  return (
    <>
      {!complete && <p>Some agent data is missing. The totals may be low.</p>}
      {truncated && <p>The history reached a limit. Some sessions may be missing.</p>}
      {!history.days[0]?.observed && complete ? (
        <p>No observations</p>
      ) : (
        <>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
            {durations.map(([key, name, tone]) => (
              <span key={key} className={tone}>
                {label(key, name)} · {formatFigure(totals, `${key}Ms`, !complete)}
              </span>
            ))}
          </div>
          {!available ? (
            <p>
              Only totals are shown because{" "}
              {scale.extended
                ? "the saved day has different time zone limits."
                : "exact observations are unavailable for this day."}
            </p>
          ) : (
            <ul className="grid max-h-40 gap-2 overflow-auto px-1">
              {lanes.map((lane) => (
                <li key={[lane.device.id, lane.streamId, lane.agentSessionId].join("/")}>
                  <details>
                    <summary className="cursor-pointer text-xs">
                      {lane.profile?.name ?? lane.agentType} · {devices.get(lane.device.id)} ·{" "}
                      {shortHerdrId(lane.agentSessionId)}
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
                  <LaneChart paths={strip(lane, scale.position).paths} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}

export function Daily({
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
  const scale = axis(date, zone, []);
  const agents = axis(date, zone, history?.lanes ?? []);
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
        {zone} · {scale.dayMs / 3600000} hours
      </p>
      <div className="mt-2 grid gap-2">
        <h3 className="font-semibold">You</h3>
        <div
          className="flex justify-between px-1 text-xs text-muted-foreground tabular-nums"
          aria-hidden="true"
        >
          {[0, 1, 2, 3, 4].map((n) => (
            <span key={n} className={n % 2 ? "@max-[16rem]:hidden" : undefined}>
              {time(scale.start + (n * scale.dayMs) / 4).slice(0, 5)}
            </span>
          ))}
        </div>
        {workStatus}
        {saved && <Saved day={saved} {...{ base, scale, time }} />}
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
        {history === null ? (
          <p>Agent history is available for the last 13 months.</p>
        ) : (
          history && <Observations history={history} scale={agents} time={time} />
        )}
      </div>
    </section>
  );
}
