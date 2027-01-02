import { liveRows } from "@/components/app/herdr-live-rows";
import { agentNames, states, tones } from "@/components/app/herdr-agent-labels";
import { Placeholder } from "@/components/app/overview/metrics";
import { workSessionLabel } from "@/components/app/herdr-format";
import { ProjectMark } from "@/components/ui/project-mark";
import { SummaryTable, ProgressBar } from "@/components/ui/summary";
import { Icon } from "@/components/ui/icon";
import { historyLabels } from "@/components/app/herdr-labels";
import { observationTime, lastSeen, relativeDay, shortDuration } from "@/lib/display";
import type { GitHubResult } from "./github";
import { available, recent, type Period, type Data } from "./read";

const stateIcons = {
  blocked: "bell",
  working: "activity",
  idle: "time",
  done: "check",
  unknown: "help",
} as const;
export function Sessions({
  agents,
  base,
  zone,
}: {
  agents: Data["agents"];
  zone: string;
  base: string;
}) {
  if (!agents.devices.length)
    return (
      <p className="px-5 py-4">
        <a className="underline" href={base + "/herdr-devices"}>
          Add a device
        </a>{" "}
        to see AI agent sessions.
      </p>
    );
  const { rows, projects: rowProjects } = liveRows(agents, new Map());

  const items = rows.filter((r) => r.current).slice(0, 5);
  return (
    <>
      {items.length ? (
        <SummaryTable label="Current sessions">
          {items.map((row) => {
            const type = agentNames[row.type];
            const name = row.name === "Unassigned" ? type : type + " · " + row.name;
            const observed = observationTime(row.observedAt, agents.checkedAt, zone);
            const links = row.targets
              .map(({ target, label, archived }) => {
                if (target.type === "workSession") {
                  const { project, timestamp } = workSessionLabel(label);
                  label = project + " · " + observationTime(timestamp, agents.checkedAt, zone);
                } else if (target.type === "task") {
                  const project = rowProjects.get(target.projectId);
                  label =
                    project && label.startsWith(project + " / ")
                      ? project + " · " + label.slice(project.length + 3)
                      : label.replace(" / ", " · ");
                }
                return label + (archived ? " · Archived" : "");
              })
              .join(" · ");
            const meta = row.name + " · " + type + " · " + row.session;
            return (
              <li key={row.key} className="min-h-0! px-3">
                <details>
                  <summary className="flex min-h-[43px] cursor-pointer list-none flex-wrap items-center gap-2 rounded-md py-1">
                    <span className="grid size-7 place-items-center rounded-md border bg-muted text-accent-foreground">
                      <Icon name={row.type === "codex" ? "orbit" : "bot"} className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1 basis-20">
                      <bdi className="block truncate font-semibold" title={name}>
                        {name}
                      </bdi>
                      <span className="block truncate text-[0.6875rem] text-muted-foreground">
                        {links || row.session}
                      </span>
                    </span>
                    <span className="ml-auto text-right text-[0.6875rem]">
                      <span className={"flex items-center justify-end gap-1 " + tones[row.state]}>
                        <Icon name={stateIcons[row.state]} className="size-3" />
                        {states[row.state]}
                      </span>
                      <time
                        dateTime={row.observedAt}
                        title={"Last observation · " + observed}
                        className="block text-muted-foreground"
                      >
                        Seen {lastSeen(row.observedAt, agents.checkedAt, zone)}
                      </time>
                    </span>
                  </summary>
                  <div className="pb-2 text-muted-foreground">
                    {meta}
                    {links && <p>{links}</p>}
                    <p>
                      Last observation ·{" "}
                      {observationTime(row.observedAt, agents.checkedAt, zone, "second")}
                    </p>
                  </div>
                </details>
              </li>
            );
          })}
        </SummaryTable>
      ) : (
        <p className="px-5 py-4">No current sessions.</p>
      )}
      {(agents.devicesTruncated ||
        agents.associationsTruncated ||
        agents.devices.some((d) => d.readingsTruncated)) && (
        <p className="px-5 py-3">Only part of the session list is available.</p>
      )}
    </>
  );
}

export function Projects({
  base,
  work,
  period,
  projects,
  details,
  loading,
  running,
  github,
}: {
  github?: GitHubResult;
  base: string;
  work?: Data["work"];
  period: Period;
  projects: Data["projects"];
  details?: Data["details"];
  loading: boolean;
  running?: Extract<Data["timer"], { state: "running" }>;
}) {
  const rows = work ? recent(work, period) : [];
  const known = available(projects, details);
  // A running project can be outside both the search page and the work report.
  const tracking =
    running && !rows.some((row) => row.id === running.projectId && row.archived)
      ? (known.find((p) => p.id === running.projectId) ?? {
          id: running.projectId,
          name: running.projectName,
          color: running.projectColor,
          icon: running.projectIcon,
        })
      : undefined;
  const labels = historyLabels(tracking ? [...known, tracking] : known);
  const first = rows
    .filter((row) => !row.archived)
    .flatMap((row) => known.filter((p) => p.id === row.id));
  const ordered = [
    ...first,
    ...projects.items.filter(
      (p) =>
        !first.includes(p) && !p.archivedAt && !rows.some((row) => row.id === p.id && row.archived),
    ),
  ];
  const list = (
    tracking ? [tracking, ...ordered.filter((p) => p.id !== tracking.id)] : ordered
  ).slice(0, 5);
  if (!list.length) return <p className="px-5 py-4">No active projects.</p>;
  const authors = "Open pull requests by all authors";
  const columns =
    "grid min-w-0 grid-cols-2 items-center gap-2 px-3 @min-[40rem]:grid-cols-[1.4fr_0.8fr_1fr_1.5fr_4.25rem_1fr_1.1fr]";
  const label = "block text-[0.6875rem] text-muted-foreground @min-[40rem]:sr-only";
  return (
    <SummaryTable
      label="Recent projects"
      heading={
        <div
          className={
            columns +
            " hidden min-h-8 border-b bg-muted/40 text-[0.6875rem] text-muted-foreground @min-[40rem]:grid"
          }
        >
          <span>Project</span>
          <span>Status</span>
          <span>Tasks done</span>
          <span>Repository</span>
          <span title={authors} aria-description={authors} className="text-right">
            Open PRs
          </span>
          <span className="text-right">This month</span>
          <span className="text-right">Last activity</span>
        </div>
      }
    >
      {list.map((p) => {
        const row = rows.find((r) => r.id === p.id);
        const item = projects.items.find((item) => item.id === p.id);
        const counts = item?.taskStatusCounts;
        const total = counts && Object.values(counts).reduce((a, b) => a + b, 0);
        const repo = item?.repository;
        const activity = github?.value?.projects.find((project) => project.projectId === p.id);
        const unknown = !work || (!row && work.otherProjects.length > 0);
        const last = row?.last;
        const savedDay = unknown
          ? "Unknown"
          : last
            ? relativeDay(last, period.today)
            : "No work in 62 days";
        const rounded = shortDuration(row?.seconds ?? 0);
        const exact = shortDuration(row?.seconds ?? 0, "exact");
        return (
          <li key={p.id} data-project-row="" className="@min-[40rem]:min-h-0!">
            <a
              className={
                columns +
                " group min-h-[47px] py-2 hover:bg-muted @min-[40rem]:min-h-[37px] @min-[40rem]:py-1"
              }
              href={base + "/projects/" + p.id}
            >
              <span className="col-span-2 min-w-0 font-semibold @min-[40rem]:col-span-1 group-focus-visible:[&_span]:line-clamp-none">
                <ProjectMark clamp {...p} name={labels.get(p.id) ?? p.name} />
              </span>
              <span>
                <span className={label}>Status</span>
                <span className="inline-block size-1.5 rounded-md bg-success" /> Active
              </span>
              <span>
                <span className={label}>Tasks done</span>
                {counts && total ? (
                  <span className="flex flex-wrap items-center gap-1">
                    <ProgressBar done={counts.DONE} total={total} />
                    <span aria-hidden="true">
                      {counts.DONE} / {total}
                    </span>
                    <span className="sr-only">
                      {counts.DONE} of {total} tasks completed
                    </span>
                  </span>
                ) : counts ? (
                  "No tasks"
                ) : (
                  "Unknown"
                )}
              </span>
              <span className="min-w-0">
                <span className={label}>Repository</span>
                {repo?.status === "connected" && repo.name ? (
                  <span className="flex items-center gap-1 text-muted-foreground">
                    <Icon name="githubMark" className="size-3.5" />
                    <span
                      className="truncate font-mono text-[0.6875rem] group-focus-visible:whitespace-normal"
                      title={repo.name}
                    >
                      {repo.name}
                    </span>
                  </span>
                ) : repo === undefined ? (
                  "Unknown"
                ) : repo === null ? (
                  <span className="text-muted-foreground">Unlinked</span>
                ) : (
                  "Needs attention"
                )}
              </span>
              <span className="tabular-nums @min-[40rem]:text-right">
                <span title={authors} aria-description={authors} className={label}>
                  Open PRs
                </span>
                {!github ? (
                  <Placeholder />
                ) : activity?.status === "read" ? (
                  activity.openPullRequests
                ) : !activity && github.value && !repo ? (
                  <span className="text-muted-foreground">–</span>
                ) : (
                  <span className="text-muted-foreground">Unknown</span>
                )}
              </span>
              <span className="tabular-nums @min-[40rem]:text-right">
                <span className={label}>This month</span>
                {loading ? (
                  <Placeholder />
                ) : unknown ? (
                  "Unknown"
                ) : (
                  <span title={exact}>
                    {rounded === exact ? (
                      exact
                    ) : (
                      <>
                        <span aria-hidden="true" className="group-focus-visible:hidden">
                          {rounded}
                        </span>
                        <span className="sr-only group-focus-visible:not-sr-only">{exact}</span>
                      </>
                    )}
                  </span>
                )}
              </span>
              <span className="@min-[40rem]:text-right">
                <span className={label}>Last activity</span>
                {tracking?.id === p.id ? (
                  <span title={loading ? undefined : "Last saved work · " + savedDay}>
                    <span className="text-success">Tracking now</span>
                    {!loading && (
                      <span className="sr-only group-focus-visible:not-sr-only group-focus-visible:block">
                        Last saved work · {savedDay}
                      </span>
                    )}
                  </span>
                ) : loading ? (
                  <Placeholder />
                ) : last ? (
                  <time dateTime={last} title={last}>
                    {savedDay}
                  </time>
                ) : (
                  savedDay
                )}
              </span>
            </a>
          </li>
        );
      })}
    </SummaryTable>
  );
}
