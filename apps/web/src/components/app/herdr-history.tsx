import type { ReactNode } from "react";
import type { HerdrHistory, HerdrHistoryQuery } from "@devws/contracts/herdr-history";
import { herdrAgentTypes } from "@devws/contracts/herdr-values";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ProjectMark } from "@/components/ui/project-mark";
import { Select } from "@/components/ui/select";
import { agentNames } from "./herdr-agent-labels";
import { roles } from "./herdr-name-labels";
import { AgentTabs, type Summary } from "./herdr-navigation";
import {
  barParts,
  deviceChoice,
  durations,
  formatFigure,
  historyLabels,
  reportLabel,
  type HistoryChoice,
  type HistoryLabels,
  incompleteFigures,
  navigation,
} from "./herdr-history-data";
import { Bars } from "./history-charts";
import { Timeline } from "./herdr-timeline";

type Choices = [string, string][];

type Props = {
  path: string;
  workspaceId: string;
  unread: Summary["unread"];
  report: HerdrHistory;
  query: HerdrHistoryQuery;
  devices: HistoryChoice[];
  profiles: HistoryChoice[];
  projects: HistoryChoice[];
};
const periods = { day: "Day", week: "Week", month: "Month" };
const groups = {
  agentType: "Agent type",
  profile: "Name",
  role: "Role",
  project: "Project",
  device: "Device",
};
const panel = "grid min-w-0 gap-4 rounded-xl border bg-card p-4";
const outline = buttonVariants({ variant: "outline" });

const columns = [
  ...durations.map(([state, label, tone]) => ({
    label,
    tone,
    key: `${state}Ms` as const,
  })),
  { key: "sessions", label: "Sessions", tone: "" },
  { key: "finishedTurns", label: "Finished turns", tone: "" },
  { key: "attentionEvents", label: "Input requests", tone: "" },
] as const;

function Figures({
  rows,
  title,
  incomplete = false,
}: {
  title: string;
  incomplete?: boolean;
  rows: {
    key: string;
    label: ReactNode;
    totals: HerdrHistory["totals"];
    incomplete?: boolean;
    observed?: boolean;
  }[];
}) {
  return (
    <section className={panel}>
      <h2 className="text-lg font-semibold">
        {title}
        {incomplete && " · Incomplete"}
      </h2>
      <table aria-label={title} className="w-full table-fixed text-left tabular-nums">
        <thead className="max-xl:sr-only">
          <tr className="text-xs text-muted-foreground">
            <th className="w-1/5 pb-2">{title}</th>
            {columns.map(({ label }) => (
              <th key={label} className="px-1 pb-2 font-medium">
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, label, totals, observed, incomplete: partial }) => (
            <tr
              key={key}
              className="border-t max-xl:grid max-xl:grid-cols-2 max-xl:gap-2 max-xl:py-3 sm:max-xl:grid-cols-4"
            >
              <th scope="row" className="col-span-full py-2 pr-3 font-semibold">
                <div className="mb-1.5">
                  {label}
                  {partial && " · Incomplete"}
                </div>
                <Bars parts={barParts(totals)} />
              </th>
              {observed === false && !partial ? (
                <td colSpan={columns.length} className="col-span-full text-muted-foreground">
                  No observations
                </td>
              ) : (
                columns.map(({ label, key }) => (
                  <td key={label} className="xl:px-1">
                    <span
                      aria-hidden="true"
                      className="block text-xs text-muted-foreground xl:hidden"
                    >
                      {label}
                    </span>
                    {formatFigure(totals, key, partial ?? incomplete)}
                  </td>
                ))
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function groupRows(
  { groups: rows, lanes }: HerdrHistory,
  by: HerdrHistoryQuery["groupBy"],
  choices: HistoryLabels,
) {
  const sorted = [...rows].sort((a, b) => b.totals.workingMs - a.totals.workingMs);
  function groupName({ key, label, archived }: HerdrHistory["groups"][number]) {
    if (key === "unassigned") return "Unassigned";
    if (by === "agentType") return agentNames[key as (typeof herdrAgentTypes)[number]];
    if (by === "role") return roles[key] ?? label;
    if (by === "device") return reportLabel(choices.device, deviceChoice({ key, label }, lanes));
    return reportLabel(choices[by], { id: key, name: label, archived });
  }
  return sorted.map((row) => {
    const { key, totals, projectColor, projectIcon } = row;
    const name = groupName(row);
    return {
      key,
      totals,
      label:
        by === "project" && key !== "unassigned" ? (
          <ProjectMark
            id={key}
            name={name}
            color={projectColor ?? null}
            icon={projectIcon ?? null}
          />
        ) : (
          <bdi>{name}</bdi>
        ),
    };
  });
}

export function AgentHistory({
  path,
  workspaceId,
  query,
  report,
  devices,
  profiles,
  projects,
  unread,
}: Props) {
  const { from, to, timeZone, asOf, totals, complete, truncated, incomplete, days } = report;
  const { previous, next, today, earliest } = navigation(report);
  const { period, groupBy, date = today, ...filters } = query;
  const todayHref = path + "?" + new URLSearchParams({ period, groupBy, ...filters });
  const href = (changes: Partial<HerdrHistoryQuery> = {}) =>
    path + "?" + new URLSearchParams({ ...query, date, ...changes });
  const clear = path + "?" + new URLSearchParams({ period, groupBy, date });
  const limited = devices.length > 20 && !query.deviceId;
  const partial = incompleteFigures(incomplete, limited);
  const choices = {
    device: historyLabels(devices),
    profile: historyLabels(profiles),
    project: historyLabels(projects),
  };
  const applied = Object.entries({
    Device: filters.deviceId && choices.device.get(filters.deviceId),
    Name: filters.profileId && choices.profile.get(filters.profileId),
    Role: filters.role && roles[filters.role],
    Project: filters.projectId && choices.project.get(filters.projectId),
    "Agent type": filters.agentType && agentNames[filters.agentType],
  }).filter(([, value]) => value);
  function choice(key: keyof HerdrHistoryQuery, label: string, options: Choices) {
    return (
      <label className="grid min-w-0 gap-1">
        {label}
        <Select name={key} defaultValue={query[key] ?? ""}>
          {key !== "groupBy" && key !== "period" && <option value="">All</option>}
          {options.map(([id, text]) => (
            <option key={id} value={id}>
              {text}
            </option>
          ))}
        </Select>
      </label>
    );
  }
  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-5 text-sm wrap-anywhere">
      <header>
        <h1 className="text-title font-semibold tracking-tight">AI agents</h1>
        <AgentTabs workspaceId={workspaceId} unread={unread} history />
      </header>
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto text-xl font-semibold text-balance">
          History · {from}
          {from !== to && " – " + to}
        </h2>
        <p className="text-muted-foreground">
          Checked at{" "}
          <time dateTime={asOf}>{new Date(asOf).toLocaleString("en-GB", { timeZone })}</time> ·{" "}
          {timeZone}
        </p>
        <a className={outline} href={href()}>
          Refresh
        </a>
      </div>
      <form method="get" action={path} autoComplete="off" className={panel}>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          <label className="grid min-w-0 gap-1 max-sm:col-span-full">
            Date
            <Input type="date" name="date" min={earliest} max={today} defaultValue={date} />
          </label>
          {choice("period", "Period", Object.entries(periods))}
          {choice("groupBy", "Group by", Object.entries(groups))}
          {choice("deviceId", "Device", [...choices.device])}
          {choice("profileId", "Name", [...choices.profile])}
          {choice("role", "Role", Object.entries(roles))}
          {choice("projectId", "Project", [...choices.project])}
          {choice(
            "agentType",
            "Agent type",
            herdrAgentTypes.map((k) => [k, agentNames[k]]),
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit">Apply</Button>
          <a href={clear} className="underline underline-offset-4">
            Clear filters
          </a>
          <div className="flex flex-wrap gap-2 sm:ml-auto">
            {previous ? (
              <a className={outline} href={href({ date: previous })}>
                Previous
              </a>
            ) : (
              <Button variant="outline" disabled>
                Previous
              </Button>
            )}
            <a className={outline} href={todayHref}>
              Today
            </a>
            {next ? (
              <a className={outline} href={href({ date: next })}>
                Next
              </a>
            ) : (
              <Button variant="outline" disabled>
                Next
              </Button>
            )}
          </div>
        </div>
      </form>
      {applied.length > 0 && (
        <p>
          Filters:{" "}
          {applied.map(([key, value], i) => (
            <span key={key}>
              {i > 0 && ", "}
              {key} <bdi>{value}</bdi>
            </span>
          ))}
        </p>
      )}
      {(!complete || truncated) && (
        <div className="grid gap-1 rounded-xl border p-4 text-warning">
          {!complete && <strong>Incomplete history. Totals can be incomplete.</strong>}
          {limited && <p>More than 20 devices. Choose one device.</p>}
          {incomplete.map(({ date, reason }) => (
            <p key={date + reason}>
              {date} ·{" "}
              {reason === "pending"
                ? "Refresh to continue."
                : "This day is too large to calculate."}
            </p>
          ))}
          {truncated && <p>Some devices, groups or runs are not shown.</p>}
        </div>
      )}
      <section className={panel}>
        <h2 className="text-lg font-semibold">Agent time{partial && " · Incomplete"}</h2>
        {partial || days.some((d) => d.observed) ? (
          <>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
              {columns.map(({ label, tone, key }) => (
                <div key={label}>
                  <dt className="text-xs text-muted-foreground xl:min-h-8">
                    {tone && (
                      <span
                        aria-hidden="true"
                        className={"mr-1 inline-block size-2.5 rounded-sm bg-current " + tone}
                      />
                    )}
                    {label}
                  </dt>
                  <dd className="mt-1 text-sm font-semibold text-balance tabular-nums">
                    {formatFigure(totals, key, partial)}
                  </dd>
                </div>
              ))}
            </dl>
            <Bars parts={barParts(totals)} />
          </>
        ) : (
          <p>No observations</p>
        )}
        <p className="text-muted-foreground">
          Agent time does not measure your work time. Do not use it for billing. Times for
          simultaneous runs add up and can exceed a day. When you group by project, each linked
          project includes the full session.
        </p>
      </section>
      {period !== "day" && (
        <Figures
          title="Days"
          rows={days.map((day) => ({
            key: day.date,
            totals: day,
            label:
              day.date < earliest ? (
                <>{day.date} · Outside date limit</>
              ) : (
                <a
                  className="underline underline-offset-4"
                  href={href({ date: day.date, period: "day" })}
                >
                  {day.date}
                </a>
              ),
            observed: day.observed,
            incomplete: incompleteFigures(incomplete, limited, day.date),
          }))}
        />
      )}
      {report.groups.length > 0 && (
        <Figures
          title={"By " + groups[groupBy].toLowerCase()}
          incomplete={partial}
          rows={groupRows(report, groupBy, choices)}
        />
      )}
      {period === "day" && <Timeline report={report} workspaceId={workspaceId} choices={choices} />}
    </main>
  );
}
