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
import { formatHerdrDuration as duration } from "./herdr-format";
import { barParts, durations, navigation } from "./herdr-history-data";
import { Bars } from "./history-charts";
import { Timeline } from "./herdr-timeline";

type Choices = [string, string][];
type Props = {
  path: string;
  workspaceId: string;
  unread: Summary["unread"];
  report: HerdrHistory;
  query: HerdrHistoryQuery;
  devices: Choices;
  profiles: Choices;
  projects: Choices;
};
const periods = { day: "Day", week: "Week", month: "Month" };
const groups = {
  agentType: "Agent type",
  profile: "Name",
  role: "Role",
  project: "Project",
  device: "Device",
};
const counts = {
  sessions: "Sessions",
  finishedTurns: "Finished turns",
  attentionEvents: "Input requests",
} as const;
const panel = "grid min-w-0 gap-4 rounded-xl border bg-card p-4";
const outline = buttonVariants({ variant: "outline" });

const columns = [
  ...durations.map(([state, label, tone]) => ({
    label,
    tone,
    value: (totals: HerdrHistory["totals"]) => duration(totals[`${state}Ms`]),
  })),
  ...Object.entries(counts).map(([key, label]) => ({
    label,
    tone: "",
    value: (totals: HerdrHistory["totals"]) => totals[key as keyof typeof counts],
  })),
];

function Figures({
  rows,
  title,
}: {
  title: string;
  rows: {
    key: string;
    label: ReactNode;
    totals: HerdrHistory["totals"];
    missing?: string;
  }[];
}) {
  return (
    <section className={panel}>
      <h2 className="text-lg font-semibold">{title}</h2>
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
          {rows.map(({ key, label, totals, missing }) => (
            <tr
              key={key}
              className="border-t max-xl:grid max-xl:grid-cols-2 max-xl:gap-2 max-xl:py-3 sm:max-xl:grid-cols-4"
            >
              <th scope="row" className="col-span-full py-2 pr-3 font-semibold">
                <div className="mb-1.5">{label}</div>
                <Bars parts={barParts(totals)} />
              </th>
              {missing ? (
                <td colSpan={columns.length} className="col-span-full text-muted-foreground">
                  {missing}
                </td>
              ) : (
                columns.map(({ label, value }) => (
                  <td key={label} className="xl:px-1">
                    <span
                      aria-hidden="true"
                      className="block text-xs text-muted-foreground xl:hidden"
                    >
                      {label}
                    </span>
                    {value(totals)}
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

function groupLabel(group: HerdrHistory["groups"][number], by: HerdrHistoryQuery["groupBy"]) {
  const { key, label, archived, projectColor, projectIcon } = group;
  if (by === "agentType") return agentNames[key as (typeof herdrAgentTypes)[number]];
  if (by === "role") return roles[key] ?? label;
  return (
    <>
      {by === "project" && key !== "unassigned" ? (
        <ProjectMark
          id={key}
          name={label}
          color={projectColor ?? null}
          icon={projectIcon ?? null}
        />
      ) : (
        <bdi>{label}</bdi>
      )}
      {archived && " · Archived"}
    </>
  );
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
  const { period, groupBy, date = today } = query;
  const href = (changes: Partial<HerdrHistoryQuery> = {}) =>
    path + "?" + new URLSearchParams({ ...query, date, ...changes });
  const clear = path + "?" + new URLSearchParams({ period, groupBy, date });
  const limited = devices.length > 20 && !query.deviceId;
  const empty = complete ? "No observations" : "Incomplete history";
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
          {choice("deviceId", "Device", devices)}
          {choice("profileId", "Name", profiles)}
          {choice("role", "Role", Object.entries(roles))}
          {choice("projectId", "Project", projects)}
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
            <a className={outline} href={href({ date: today })}>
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
        <h2 className="text-lg font-semibold">Agent time</h2>
        {days.some((d) => d.observed) ? (
          <>
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-8">
              {columns.map(({ label, tone, value }) => (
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
                    {value(totals)}
                  </dd>
                </div>
              ))}
            </dl>
            <Bars parts={barParts(totals)} />
          </>
        ) : (
          <p>{empty}</p>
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
            missing: day.observed
              ? undefined
              : limited || incomplete.some((i) => i.date === day.date)
                ? "Incomplete history"
                : "No observations",
          }))}
        />
      )}
      {report.groups.length > 0 && (
        <Figures
          title={"By " + groups[groupBy].toLowerCase()}
          rows={[...report.groups]
            .sort((a, b) => b.totals.workingMs - a.totals.workingMs)
            .map((group) => ({
              key: group.key,
              label: groupLabel(group, groupBy),
              totals: group.totals,
            }))}
        />
      )}
      {period === "day" && <Timeline report={report} workspaceId={workspaceId} />}
    </main>
  );
}
