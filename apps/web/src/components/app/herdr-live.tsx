"use client";

import type { HerdrMonitoring } from "@devws/contracts/herdr-monitoring";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { ProjectMark } from "@/components/ui/project-mark";
import { Select } from "@/components/ui/select";
import { Avatar, EmptyState } from "@/components/ui/surfaces";
import {
  agentPath,
  states,
  tones,
  observedState,
  agentKey,
  identity,
  agentNames as labels,
} from "./herdr-agent-labels";
import {
  formatHerdrTimestamp,
  shortHerdrId,
  workSessionLabel,
  workSessionText,
} from "./herdr-format";

const order = Object.keys(states);
const fields = {
  state: "State",
  device: "Device",
  project: "Project",
  role: "Role",
  type: "Agent type",
};
type Field = keyof typeof fields;
type Names = ReadonlyMap<string, string | null>;
const empty = { search: "", state: "", device: "", project: "", role: "", type: "" };

function rowsFor(data: HerdrMonitoring, names: Names) {
  const links = new Map<string, HerdrMonitoring["associations"]>();
  const projects = new Map<string, string>();
  for (const link of data.associations) {
    const { agent, firstStreamId, target, label } = link;
    // Keep legacy links on their original stream even if a session ID is reused.
    const key = agentKey({
      ...agent,
      streamId: typeof firstStreamId === "string" ? firstStreamId : agent.streamId,
    });
    const group = links.get(key) ?? [];
    group.push(link);
    links.set(key, group);
    if (target.type === "project") projects.set(target.projectId, label);
    if (target.type === "workSession")
      projects.set(target.projectId, workSessionLabel(label).project);
  }
  for (const device of data.devices) {
    for (const project of device.activity.byProject) projects.set(project.projectId, project.label);
  }
  const rows = data.devices
    .flatMap(({ id, streamId, readings, coverage }) =>
      readings.map((row) => {
        const { name, role, firstStreamId } = identity(row);
        const { agentSessionId, agentType: type, observedAt, status } = row;
        const key = agentKey({
          deviceId: id,
          streamId: firstStreamId ?? streamId ?? "",
          agentSessionId,
        });
        const deviceName = names.get(id) || shortHerdrId(id);
        const state = observedState(coverage, status);
        const targets = links.get(key) ?? [];
        const session = shortHerdrId(agentSessionId);
        const search = [
          name,
          session,
          role,
          type,
          labels[type],
          row.provider,
          labels[row.provider],
          deviceName,
          ...targets.map((link) => projects.get(link.target.projectId) ?? link.label),
        ]
          .join(" ")
          .toLowerCase();
        return {
          key,
          agentSessionId,
          suggested: "suggestion" in row && !!row.suggestion,
          name,
          role,
          type,
          state,
          status,
          observedAt,
          session,
          deviceName,
          device: id,
          targets,
          search,
          provider: labels[row.provider],
          current: coverage === "current",
        };
      }),
    )
    .sort(
      (a, b) =>
        order.indexOf(a.state) - order.indexOf(b.state) || b.observedAt.localeCompare(a.observedAt),
    );
  const options: Record<Field, Map<string, string>> = {
    state: new Map(Object.entries(states)),
    device: new Map(),
    project: new Map(),
    role: new Map(),
    type: new Map(),
  };
  for (const row of rows) {
    options.device.set(row.device, row.deviceName);
    if (row.role) options.role.set(row.role, row.role);
    options.type.set(row.type, labels[row.type]);
    for (const {
      target: { projectId },
      label,
    } of row.targets)
      options.project.set(projectId, projects.get(projectId) ?? label);
  }
  return { rows, options };
}

function AgentRow({
  row,
  workspaceId,
}: {
  workspaceId?: string;
  row: ReturnType<typeof rowsFor>["rows"][number];
}) {
  const href = workspaceId && agentPath(workspaceId, row.device, row.agentSessionId);
  const time = <time dateTime={row.observedAt}>{formatHerdrTimestamp(row.observedAt)}</time>;
  const cells = {
    Agent: (
      <div className="flex items-center gap-2.5">
        <Avatar name={row.name === "Unassigned" ? labels[row.type] : row.name} />
        <div>
          <a className="font-semibold text-foreground underline underline-offset-4" href={href}>
            <bdi>{row.name}</bdi>
          </a>
          {row.suggested && (
            <a className="block text-xs underline" href={href}>
              Same agent as before?
            </a>
          )}
          <p className="text-xs">
            {labels[row.type]} · {row.session}
          </p>
        </div>
      </div>
    ),
    State: (
      <span className={"inline-flex items-center gap-1.5 font-medium " + tones[row.state]}>
        <span className="size-2 shrink-0 rounded-full bg-current" />
        {states[row.state]}
      </span>
    ),
    Role: row.role || "—",
    Links: row.targets.length
      ? row.targets.map(({ id, target, label, origin, archived, projectColor, projectIcon }) => (
          <div key={id} className="grid gap-1">
            <ProjectMark
              id={target.projectId}
              color={projectColor}
              icon={projectIcon}
              name={`${origin === "automatic" ? "Automatic" : "Manual"} link to ${target.type === "workSession" ? workSessionText(label) : label}`}
            />
            <span className="text-xs">
              {{ project: "Project", task: "Task", workSession: "Work session" }[target.type]}
              {archived && " · Archived"}
            </span>
          </div>
        ))
      : "—",
    Device: <bdi>{row.deviceName}</bdi>,
    Provider: row.provider,
    "Last observed": row.current ? (
      time
    ) : (
      <span>
        Last observed {states[row.status]} · {time}
      </span>
    ),
  };
  return (
    <tr
      className={
        "max-xl:grid max-xl:gap-2 max-xl:p-4 max-xl:sm:grid-cols-2 [&+tr]:border-t " +
        (row.state === "blocked" ? "bg-warning/5" : "")
      }
    >
      {Object.entries(cells).map(([field, value]) => (
        <td
          key={field}
          className="min-w-0 max-xl:flex max-xl:items-start max-xl:justify-between max-xl:gap-3 max-xl:first:col-span-full xl:px-2 xl:py-4 xl:first:pl-4 xl:[tr+tr_&]:border-t"
        >
          {field !== "Agent" && (
            <span aria-hidden="true" className="shrink-0 text-xs font-medium xl:hidden">
              {field}
            </span>
          )}
          <div className="grid min-w-0 gap-2">{value}</div>
        </td>
      ))}
    </tr>
  );
}
const metric =
  "flex flex-col items-start justify-between gap-2 rounded-xl sm:flex-row sm:flex-wrap sm:items-center border bg-card p-3 text-left font-medium sm:p-4";

export function HerdrLive({
  data,
  names,
  workspaceId,
}: {
  workspaceId?: string;
  data: HerdrMonitoring;
  names: Names;
}) {
  const [filters, set] = useState(empty);
  const { rows, options } = useMemo(() => rowsFor(data, names), [data, names]);
  const { state, device, project, role, type, search } = filters;
  const term = search.trim().toLowerCase();
  const shown = rows.filter(
    (row) =>
      (!state || row.state === state) &&
      (!role || row.role === role) &&
      (!type || row.type === type) &&
      (!device || row.device === device) &&
      (!project || row.targets.some((link) => link.target.projectId === project)) &&
      row.search.includes(term),
  );
  const online = data.devices.filter((d) => d.freshness === "online").length;
  const active = data.devices.filter((d) => d.freshness !== "revoked").length;
  const limited = data.devices
    .filter((d) => d.readingsTruncated)
    .map((d) => names.get(d.id) || shortHerdrId(d.id))
    .join(", ");
  return (
    <section aria-label="Live agents" className="grid min-w-0 gap-4 text-sm">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 max-sm:[&_svg]:hidden">
        {(["working", "blocked", "idle"] as const).map((key) => (
          <button
            key={key}
            type="button"
            className={
              metric + " hover:border-primary aria-pressed:border-primary aria-pressed:bg-accent"
            }
            aria-pressed={state === key}
            onClick={() => set({ ...filters, state: state === key ? "" : key })}
          >
            <span className={"flex items-center gap-2 " + tones[key]}>
              <Icon name={key === "working" ? "activity" : key === "blocked" ? "help" : "time"} />
              {states[key]}
            </span>
            <strong className="text-title">{rows.filter((row) => row.state === key).length}</strong>
          </button>
        ))}
        <div className={metric}>
          <span className="flex items-center gap-2 text-accent-foreground">
            <Icon name="device" />
            Online devices
          </span>
          <strong className="text-title">
            {online} <span className="text-sm font-medium text-muted-foreground">/ {active}</span>
          </strong>
        </div>
      </div>
      {limited && (
        <p className="wrap-anywhere text-warning">
          Counts and list include only the first 256 agents per device for {limited}.
        </p>
      )}
      {data.devicesTruncated && (
        <p>
          More devices are available.{" "}
          <a href="?" className="underline">
            Show all devices
          </a>
        </p>
      )}
      {active > 0 && !online && <p>All active devices are offline.</p>}
      {!!data.devices.length && (
        <>
          <div className="grid min-w-0 grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-[1.6fr_repeat(5,minmax(0,1fr))]">
            <label className="relative col-span-2 sm:col-span-1">
              <Icon
                name="search"
                className="absolute top-2.5 left-3 size-4 text-muted-foreground"
              />
              <Input
                type="search"
                aria-label="Search agents"
                placeholder="Search agents…"
                className="ps-9"
                value={search}
                onChange={(event) => set({ ...filters, search: event.target.value })}
              />
            </label>
            {(Object.keys(fields) as Field[]).map((field) => (
              <Select
                key={field}
                aria-label={fields[field]}
                value={filters[field]}
                onChange={(event) => set({ ...filters, [field]: event.target.value })}
              >
                <option value="">{fields[field]}</option>
                {filters[field] && !options[field].has(filters[field]) && (
                  <option value={filters[field]}>Unavailable</option>
                )}
                {[...options[field]].map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                    {(field === "project" || field === "device") && label !== id.slice(0, 8)
                      ? " · " + id.slice(-8)
                      : ""}
                  </option>
                ))}
              </Select>
            ))}
          </div>
          <div className="flex items-center justify-between gap-2 text-muted-foreground">
            <span>
              {shown.length} of {rows.length} agents
            </span>
            <Button variant="outline" onClick={() => set(empty)}>
              Clear filters
            </Button>
          </div>
          {shown.length ? (
            <table className="w-full table-fixed border-separate border-spacing-0 rounded-xl border bg-card text-left wrap-anywhere text-muted-foreground max-xl:block">
              <caption className="sr-only">Agents</caption>
              <thead className="max-xl:sr-only">
                <tr>
                  {["Agent", "State", "Role", "Links", "Device", "Provider", "Last observed"].map(
                    (label) => (
                      <th
                        key={label}
                        scope="col"
                        className="border-b px-2 py-3 text-xs font-medium first:w-[18%] first:pl-4 nth-4:w-[21%] nth-6:w-[10%]"
                      >
                        {label}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody className="max-xl:block">
                {shown.map((row) => (
                  <AgentRow workspaceId={workspaceId} key={row.key} row={row} />
                ))}
              </tbody>
            </table>
          ) : rows.length ? (
            <EmptyState>No matching agents.</EmptyState>
          ) : (
            <EmptyState>No agent observations.</EmptyState>
          )}
        </>
      )}
    </section>
  );
}
