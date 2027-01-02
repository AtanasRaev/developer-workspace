import type { GitHubActivity } from "@devws/contracts";
import { historyLabels } from "@/components/app/herdr-labels";
import { link } from "@/components/app/overview/blocks";
import { Icon } from "@/components/ui/icon";
import { color } from "./activity-data";
import type { available } from "./read";

type Project = GitHubActivity["projects"][number];
type Read = Extract<Project, { status: "read" }>;
type Event = Read["events"][number];
type Choices = ReturnType<typeof available>;
export type GitHubResult = { value?: GitHubActivity; error?: string; waiting?: boolean };

const symbols = {
  commit: ["Commit", "M2 12h6m8 0h6M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0"],
  opened: [
    "PR opened",
    "M6 8v13M3 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M13 5h2q3 0 3 3v8m-3 3a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  ],
  merged: [
    "PR merged",
    "M6 8v13M3 5a3 3 0 1 0 6 0 3 3 0 1 0-6 0M6 8q0 9 9 10m0 0a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  ],
} as const;

function SymbolIcon({ type }: { type: Event["type"] }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      className="size-4"
    >
      <path d={symbols[type][1]} />
    </svg>
  );
}

export function GitHubKey() {
  return (["commit", "opened", "merged"] as const).map((type) => (
    <span key={type} className="flex items-center gap-1">
      <SymbolIcon type={type} />
      {symbols[type][0]}
    </span>
  ));
}

const reasons = {
  no_permission: "GitHub permission is missing.",
  not_read: "The repository was not read.",
  unavailable: "GitHub is unavailable.",
  needs_attention: "Check the repository connection.",
  history: "Some commits may be missing.",
  branches: "Some branches were not read.",
  unlinked: "GitHub could not identify some commit authors.",
  pull_requests: "Some PR events may be missing.",
};

export function activity(result: GitHubResult | undefined, choices: Choices) {
  const labels = historyLabels(choices);
  const events = [];
  const issues = [];
  for (const project of result?.value?.projects ?? []) {
    const id = project.projectId;
    const name = labels.get(id) ?? "Project · " + id.slice(-8);
    if (project.status !== "read") {
      issues.push({ id, name, reason: reasons[project.status] });
      continue;
    }
    if (project.incomplete.length)
      issues.push({ id, name, reason: project.incomplete.map((key) => reasons[key]).join(" ") });
    const item = choices.find((p) => p.id === id);
    for (const event of project.events) {
      const label =
        symbols[event.type][0] +
        " · " +
        (event.type === "commit"
          ? event.shortId + " " + event.subject
          : "#" + event.number + " " + event.title);
      events.push({
        name,
        label,
        event,
        tone: item ? color(item) : "text-muted-foreground",
        stamp: Date.parse(event.time),
      });
    }
  }
  events.sort((a, b) => a.stamp - b.stamp);
  const commits = events.filter((row) => row.event.type === "commit").length;
  const prs = events.length - commits;
  const summary =
    commits +
    (commits === 1 ? " commit, " : " commits, ") +
    prs +
    (prs === 1 ? " PR event" : " PR events");
  const connected = choices.some((p) => "repository" in p && p.repository);
  return { events, issues, summary, result, connected };
}
type Activity = ReturnType<typeof activity>;
type Time = (value: string) => string;

function groupLabel(items: Activity["events"]) {
  const kinds = (["merged", "opened", "commit"] as const)
    .map((type) => ({ type, count: items.filter((row) => row.event.type === type).length }))
    .filter((kind) => kind.count);
  return {
    representative: items.find((row) => row.event.type === kinds[0]!.type)!,
    label: kinds.map(({ type, count }) => symbols[type][0] + " × " + count).join(", "),
  };
}

function marks(events: Activity["events"], width: number, fraction: (t: number) => number) {
  const groups: { left: number; start: number; items: Activity["events"] }[] = [];
  events.forEach((row, index) => {
    const left = Math.max(12, Math.min(width - 12, fraction(row.stamp) * width));
    const last = groups.at(-1);
    if (last && left - last.left < 24) last.items.push(row);
    else groups.push({ left, start: index, items: [row] });
  });
  return groups;
}

export function GitHubLane({
  model,
  connect,
  time,
  width,
  fraction,
  now,
  retry,
  open,
}: {
  model: Activity;
  connect: string;
  time: Time;
  width: number;
  fraction: (t: number) => number;
  now?: number;
  retry: () => void;
  open: () => void;
}) {
  const { result, events, issues, summary } = model;
  const linked = result?.value?.projects.length;
  const partial = issues.length > 0;
  const again = (
    <button
      type="button"
      aria-label="Try again for GitHub"
      className="-my-1 min-h-6 underline"
      onClick={retry}
    >
      Try again
    </button>
  );
  return (
    <>
      <div className="flex min-h-9 min-w-0 items-center justify-between gap-2 @min-[32rem]:block">
        <h3 className="flex items-center gap-2 font-semibold">
          <Icon name="githubMark" className="size-3.5" />
          GitHub
        </h3>
        <span
          title={linked && !partial && !result?.waiting ? summary : undefined}
          className="block min-w-0 text-[0.65625rem] leading-4 wrap-anywhere text-muted-foreground"
        >
          {result?.waiting ? null : partial ? (
            <>Incomplete · {again}</>
          ) : result?.error ? (
            "Unknown"
          ) : linked ? (
            summary
          ) : null}
        </span>
      </div>
      <div className="relative flex min-h-9 min-w-0 items-center text-muted-foreground">
        {!result ? (
          <span role="status">Loading GitHub…</span>
        ) : result.error ? (
          <span>
            {result.error} {again}
          </span>
        ) : !linked && !result.waiting ? (
          model.connected ? (
            "GitHub activity is unavailable."
          ) : (
            link(connect, "Connect GitHub")
          )
        ) : (
          <>
            {(events.length || result.waiting) && width ? (
              <div
                className={
                  result.waiting && events.length
                    ? "absolute inset-x-0 bottom-0 flex h-6 items-center"
                    : "absolute inset-0 flex items-center"
                }
              >
                <div className="w-full border-t" />
                {result.waiting && (
                  <span
                    role="status"
                    className={
                      events.length
                        ? "absolute bottom-full left-0 z-10 bg-card pr-1 text-[10px] leading-3"
                        : "absolute left-0 bg-card pr-2"
                    }
                  >
                    GitHub activity loads shortly
                  </span>
                )}
                {marks(events, width, fraction).map(({ left, start, items }) => {
                  const group = items.length > 1 ? groupLabel(items) : undefined;
                  const { tone, event, name } = group?.representative ?? items[0]!;
                  const title = items
                    .map((row) => time(row.event.time) + " · " + row.name + " · " + row.label)
                    .join("\n");
                  return (
                    <button
                      type="button"
                      key={start}
                      style={{ left }}
                      title={title}
                      aria-label={
                        group
                          ? items.length +
                            " GitHub events · " +
                            group.label +
                            " · " +
                            name +
                            " · " +
                            time(event.time)
                          : title
                      }
                      className={
                        "absolute flex size-6 -translate-x-1/2 items-center justify-center rounded-full bg-card font-semibold hover:bg-muted " +
                        tone
                      }
                      onClick={() => {
                        open();
                        requestAnimationFrame(() =>
                          document.getElementById("github-event-" + start)?.focus(),
                        );
                      }}
                    >
                      <SymbolIcon type={event.type} />
                      {group && (
                        <span className="absolute -top-0.5 right-0 min-w-2.5 rounded-full bg-card text-[9px] leading-2.5">
                          {items.length}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            ) : null}
            {!events.length && !result.waiting && (
              <span>{partial ? "Some activity is unavailable." : "No events"}</span>
            )}
          </>
        )}
        {now !== undefined && (
          <i
            aria-hidden="true"
            className="pointer-events-none absolute top-0 hidden h-full border-l border-primary @min-[32rem]:block"
            style={{ left: fraction(now) * 100 + "%" }}
          />
        )}
      </div>
    </>
  );
}

export function GitHubDetails({ model, time }: { model: Activity; time: Time }) {
  const { events, issues } = model;
  return (
    <div className="grid gap-1 border-t pt-2 text-muted-foreground">
      <p>
        Only work by the connected GitHub account appears here. Commits from unlinked email
        addresses can be missing. The Open PRs count includes all authors at the time of the last
        read.
      </p>
      {issues.map(({ id, name, reason }) => (
        <p key={id}>
          {name} · {reason}
        </p>
      ))}
      {events.length > 0 && (
        <ul aria-label="GitHub events">
          {events.map(({ event, label, name, tone }, index) => (
            <li key={index}>
              <a
                className="flex min-h-6 items-baseline gap-2 hover:underline"
                id={"github-event-" + index}
                href={event.url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <span className={tone}>
                  <SymbolIcon type={event.type} />
                </span>
                <span>
                  {time(event.time)} · {name} · {label}
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
