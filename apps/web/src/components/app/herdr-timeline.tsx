import type { HerdrHistory } from "@devws/contracts/herdr-history";
import { ProjectMark } from "@/components/ui/project-mark";
import { agentNames, agentPath } from "./herdr-agent-labels";
import { formatHerdrDuration as duration, shortHerdrId } from "./herdr-format";
import { LaneChart } from "./history-charts";
import { axis, durations, strip, reportLabel, type HistoryLabels } from "./herdr-history-data";

const marks = { finished: "Finished turn", attention: "Input request" };
const labels = Object.fromEntries(durations.map(([key, label]) => [key, label]));

export function Timeline({
  report,
  workspaceId,
  choices,
}: {
  report: HerdrHistory;
  workspaceId: string;
  choices: HistoryLabels;
}) {
  const { from, timeZone, lanes, detailAvailable } = report;
  if (!detailAvailable) return <p>Exact times are not available for this day.</p>;
  if (!lanes?.length) return null;
  const { start, end, extended, dayMs, position } = axis(from, timeZone, lanes);
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    timeZoneName: dayMs !== 86400000 || extended ? "shortOffset" : undefined,
  });
  const time = (value: string | number) => clock.format(new Date(value)).replace(".000", "");
  const tick = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" });
  return (
    <section className="grid min-w-0 gap-3 rounded-xl border bg-card p-4">
      <h2 className="text-lg font-semibold">Timeline · {dayMs / 3600000} h</h2>
      {extended && <p>The timeline extends beyond this day to include saved times.</p>}
      <p className="text-muted-foreground">
        Upper marks show finished turns. Lower marks show input requests. Very short intervals are
        drawn wider than they are.
      </p>
      <div className="grid grid-cols-8 items-center text-xs tabular-nums">
        <span className="col-span-2 col-start-1 row-start-1 justify-self-start max-xl:col-span-4">
          {time(start)}
        </span>
        {[1, 2, 3].map((i) => (
          <span
            key={i}
            className={
              "row-start-1 -translate-x-1/2 justify-self-start max-xl:hidden " +
              ["", "col-start-3", "col-start-5", "col-start-7"][i]
            }
          >
            {tick.format(start + ((end - start) * i) / 4)}
          </span>
        ))}
        <span className="col-span-2 col-start-7 row-start-1 justify-self-end text-right max-xl:col-span-4 max-xl:col-start-5">
          {time(end)}
        </span>
      </div>
      {lanes.map((lane) => {
        const { device, agentSessionId, streamId, profile, agentType, projects, intervals } = lane;
        const { working, paths } = strip(lane, position);
        const name = profile ? reportLabel(choices.profile, profile) : "Unassigned";
        const run = name + " · " + agentNames[agentType] + " " + shortHerdrId(agentSessionId);
        const machine = reportLabel(choices.device, {
          ...device,
          name: device.name || shortHerdrId(device.id),
        });
        const stream = streamId ? " · Stream " + shortHerdrId(streamId) : "";
        const lines = [
          ...intervals.map((i) => ({
            at: i.start,
            text: `${time(i.start)} – ${time(i.end)} · ${labels[i.state]}`,
          })),
          ...lane.marks.map((m) => ({ at: m.time, text: time(m.time) + " · " + marks[m.kind] })),
        ].sort((a, b) => a.at.localeCompare(b.at));
        return (
          <article
            key={[device.id, streamId, agentSessionId, agentType].join("/")}
            className="grid min-w-0 gap-2 border-t pt-3"
          >
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h3 className="font-semibold">
                {streamId === null ? (
                  <a
                    className="underline underline-offset-4"
                    href={agentPath(workspaceId, device.id, agentSessionId) + "?durable=true"}
                  >
                    {run}
                    <span className="sr-only"> · {machine}</span>
                  </a>
                ) : (
                  run + stream
                )}
              </h3>
              <span>{machine}</span>
              <strong className="ml-auto">Working · {duration(working)}</strong>
            </div>
            {profile?.releasedAt && <p>Name released at {time(profile.releasedAt)}</p>}
            {projects.length > 0 && (
              <ul className="flex flex-wrap gap-3">
                {projects.map((p) => (
                  <li key={p.id}>
                    <ProjectMark {...p} name={reportLabel(choices.project, p)} />
                  </li>
                ))}
              </ul>
            )}
            <LaneChart paths={paths} />
            <details>
              <summary className="w-fit cursor-pointer underline underline-offset-4">
                Show times
                <span className="sr-only">
                  {" "}
                  for {run} · {machine}
                  {stream}
                </span>
              </summary>
              <p className="mt-2 text-xs whitespace-pre-line tabular-nums">
                {lines.map((l) => l.text).join("\n") || "No intervals or marks."}
              </p>
            </details>
          </article>
        );
      })}
    </section>
  );
}
