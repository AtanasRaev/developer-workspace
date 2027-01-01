import { Temporal } from "@js-temporal/polyfill";
import { Agents } from "@/components/app/overview/agents";
import { liveRows } from "@/components/app/herdr-live-rows";
import { Metric, Amounts, Missing } from "@/components/app/overview/metrics";
import { Share } from "@/components/app/budget-share";
import { duration } from "@/components/app/time-entries/duration";
import { ProjectMark } from "@/components/ui/project-mark";
import { historyLabels } from "@/components/app/herdr-labels";
import { available, figures, recent, type Period, type Data } from "./read";

export function Figures({
  work,
  money,
  period,
  base,
}: {
  work?: Data["work"];
  money?: Data["money"];
  period: Period;
  base: string;
}) {
  const totals = work && figures(work, period);
  const finance = money && { history: money };
  const format = (value?: number) => (value === undefined ? undefined : duration(value));
  return (
    <>
      <dl className="grid grid-cols-2 gap-y-3 tabular-nums sm:grid-cols-3 xl:grid-cols-5 xl:divide-x">
        <Metric icon="time" label="Worked today">
          {format(totals?.today)}
        </Metric>
        <Metric icon="time" label="This week" note="Monday to Sunday">
          {format(totals?.week)}
        </Metric>
        <Metric
          icon="time"
          label="This month"
          note={<time dateTime={period.from.slice(0, 7)}>{period.from.slice(0, 7)}</time>}
        >
          {format(totals?.seconds)}
        </Metric>
        <Metric
          icon="time"
          label="Billable this month"
          note={
            totals && totals.seconds > 0 ? (
              <>
                <Share
                  percent={String(Math.round((1000 * totals.billable) / totals.seconds) / 10)}
                />
                {totals.undecided > 0 && (
                  <span className="mt-1 block">
                    Without a billing decision · {duration(totals.undecided)}
                  </span>
                )}
              </>
            ) : undefined
          }
        >
          {format(totals?.billable)}
        </Metric>
        <Metric
          icon="clients"
          label="Estimated earnings"
          note={
            <>
              <span className="block">Received this month</span>
              {finance ? <Amounts finance={finance} field="received" /> : "Unknown"}
            </>
          }
        >
          {finance && <Amounts finance={finance} field="estimated" />}
        </Metric>
      </dl>
      {finance && finance.history.periods[0]!.noRateSeconds > 0 && (
        <p className="px-4 pt-3">
          <Missing finance={finance} />
          {" · "}
          <a className="underline" href={base + "/finances"}>
            Find the projects in Finances and set rates for future work
          </a>
        </p>
      )}
    </>
  );
}

export function Sessions({ agents, base }: { agents: Data["agents"]; base: string }) {
  if (!agents.devices.length)
    return (
      <p className="px-5 py-4">
        <a className="underline" href={base + "/herdr-devices"}>
          Add a device
        </a>{" "}
        to see AI agent sessions.
      </p>
    );
  const { rows } = liveRows(agents, new Map());
  return (
    <Agents
      data={{
        items: rows.filter((r) => r.current).slice(0, 5),
        limited: agents.associationsTruncated || agents.devices.some((d) => d.readingsTruncated),
      }}
      empty="No current sessions."
    />
  );
}

export function Projects({
  base,
  work,
  period,
  projects,
  details,
}: {
  base: string;
  work?: Data["work"];
  period: Period;
  projects: Data["projects"];
  details?: Data["details"];
}) {
  const rows = work ? recent(work, period) : [];
  const known = available(projects, details);
  const labels = historyLabels(known);
  const first = rows.flatMap((row) => known.filter((p) => p.id === row.id));
  const list = [
    ...first,
    ...projects.items.filter((p) => !first.includes(p) && !p.archivedAt),
  ].slice(0, 5);
  const yesterday = Temporal.PlainDate.from(period.today).subtract({ days: 1 }).toString();
  if (!list.length) return <p className="px-5 py-4">No active projects.</p>;
  const columns =
    "grid min-w-0 grid-cols-2 items-center gap-2 px-5 py-3 md:grid-cols-[minmax(0,2fr)_1fr_1fr_1fr]";
  return (
    <>
      <div className={columns + " hidden text-xs text-muted-foreground md:grid"} aria-hidden="true">
        <span>Project</span>
        <span>Tasks done</span>
        <span>This month</span>
        <span>Last worked</span>
      </div>
      <ul aria-label="Recent projects" className="divide-y">
        {list.map((p) => {
          const row = rows.find((r) => r.id === p.id);
          const counts = "taskStatusCounts" in p ? p.taskStatusCounts : null;
          const last = row?.last;
          const unknown = !work || (!row && work.otherProjects.length > 0);
          return (
            <li key={p.id}>
              <a className={columns + " hover:bg-muted"} href={base + "/projects/" + p.id}>
                <div className="col-span-2 min-w-0 md:col-span-1">
                  <div className="font-medium">
                    <ProjectMark {...p} name={labels.get(p.id) ?? p.name} />
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {"repository" in p
                      ? p.repository?.status === "connected"
                        ? p.repository.name
                        : null
                      : "Repository unknown"}
                  </p>
                </div>
                <span>
                  <span className="block text-xs text-muted-foreground md:sr-only">Tasks done</span>
                  {counts
                    ? counts.DONE + " of " + Object.values(counts).reduce((a, b) => a + b, 0)
                    : "Unknown"}
                </span>
                <span>
                  <span className="block text-xs text-muted-foreground md:sr-only">This month</span>
                  {unknown ? "Unknown" : duration(row?.seconds ?? 0)}
                </span>
                <span className="text-xs text-muted-foreground">
                  <span className="block md:sr-only">Last worked</span>
                  {unknown
                    ? "Unknown"
                    : last === period.today
                      ? "Today"
                      : last === yesterday
                        ? "Yesterday"
                        : last || "No work in 62 days"}
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </>
  );
}
