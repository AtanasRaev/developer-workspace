"use client";

import type {
  HerdrTargetOptions,
  HerdrLinkInput,
  HerdrMonitoring as MonitoringData,
  HerdrMonitoringQuery,
} from "@devws/contracts/herdr-monitoring";
import {
  herdrTargetIdSeparator,
  herdrTargetSearchMaxLength,
} from "@devws/contracts/herdr-target-values";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";

const freshnessLabels = { online: "Online", offline: "Offline", revoked: "Revoked" };
const coverageLabels = {
  current: "Current stream",
  stale: "Stale observations",
  awaitingBaseline: "Awaiting baseline",
};
const targetLabels = { project: "Project", task: "Task", workSession: "Work session" };
const statusLabels = {
  idle: "Idle",
  working: "Working",
  blocked: "Blocked",
  done: "Done",
  unknown: "Unknown",
};
const fieldClass = "w-full min-w-0 rounded-md border border-input bg-background px-2 py-1";

type Agent = HerdrLinkInput["agent"];
type Target = HerdrLinkInput["target"];
type TargetType = Target["type"];

function agentKey(agent: Agent) {
  return `${agent.deviceId}/${agent.streamId}/${agent.agentSessionId}`;
}

function agentLabel(agent: Agent, type: string = "Agent") {
  return `${type} ${agent.agentSessionId.slice(0, 8)} · device ${agent.deviceId.slice(0, 8)} · stream ${agent.streamId.slice(0, 8)}`;
}

function targetId(target: Target) {
  switch (target.type) {
    case "project":
      return target.projectId;
    case "task":
      return target.taskId;
    case "workSession":
      return target.workSessionId;
  }
}

function targetLabel(target: Target, label: string) {
  return target.type === "workSession"
    ? label
    : `${label}${herdrTargetIdSeparator}${targetId(target)}`;
}

function LinkForm({
  agents,
  apiPath,
  refreshCount,
  pending,
  onSave,
}: {
  agents: { agent: Agent; label: string }[];
  apiPath: string;
  refreshCount: number;
  pending: boolean;
  onSave: (input: HerdrLinkInput) => void;
}) {
  const [agentId, setAgentId] = useState("");
  const [type, setType] = useState<TargetType>("project");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState({ search: "", page: 1 });
  const [result, setResult] = useState<{ refreshCount: number; options?: HerdrTargetOptions }>();
  const [selection, setSelection] = useState<{ id: string; label: string }>();
  const selectedReferenceId = useId();

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ type, search: query.search, page: String(query.page) });
    async function load() {
      try {
        const response = await fetch(`${apiPath}/targets?${params}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const { data } = (await response.json()) as { data: HerdrTargetOptions };
        if (controller.signal.aborted) return;
        setResult({ refreshCount, options: data });
        setSelection((selected) =>
          selected &&
          data.items.some(
            ({ target, label }) => targetId(target) === selected.id && label === selected.label,
          )
            ? selected
            : undefined,
        );
      } catch {
        if (!controller.signal.aborted) setResult({ refreshCount });
      }
    }
    void load();
    return () => controller.abort();
  }, [apiPath, type, query, refreshCount]);

  function searchPage(nextSearch: string, page: number) {
    setResult(undefined);
    setSelection(undefined);
    setQuery({ search: nextSearch, page });
  }

  const agent = agents.find(({ agent }) => agentKey(agent) === agentId)?.agent;
  const currentResult = result?.refreshCount === refreshCount ? result : undefined;
  const options = currentResult?.options;
  const error = currentResult && !options;
  const selected = options?.items.find(
    ({ target, label }) => targetId(target) === selection?.id && label === selection.label,
  );
  const target = selected?.target;

  return (
    <div className="grid gap-3 rounded-lg border p-3">
      <form
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          searchPage(search, 1);
        }}
      >
        <label className="grid gap-1">
          Target type
          <select
            className={fieldClass}
            value={type}
            onChange={(event) => {
              setType(event.currentTarget.value as TargetType);
              setSearch("");
              searchPage("", 1);
            }}
          >
            {Object.entries(targetLabels).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1">
          Find target
          <input
            className={fieldClass}
            type="search"
            maxLength={herdrTargetSearchMaxLength}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
        </label>
        <Button type="submit" variant="outline" className="w-fit">
          Search
        </Button>
      </form>
      {error && <p role="alert">Could not load targets. Select Search to try again.</p>}
      {!error && !options && <p role="status">Loading targets…</p>}
      {options && !options.items.length && <p role="status">No active targets found.</p>}
      {options && (query.page > 1 || options.hasMore) && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={query.page === 1}
            onClick={() => searchPage(query.search, query.page - 1)}
          >
            Previous targets
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!options.hasMore}
            onClick={() => searchPage(query.search, query.page + 1)}
          >
            Next targets
          </Button>
        </div>
      )}
      <form
        className="grid gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (agent && target) onSave({ agent, target });
        }}
      >
        <label className="grid gap-1">
          Agent session
          <select
            className={fieldClass}
            value={agent ? agentId : ""}
            onChange={(event) => setAgentId(event.currentTarget.value)}
          >
            <option value="">Select an agent session</option>
            {agents.map(({ agent, label }) => (
              <option key={agentKey(agent)} value={agentKey(agent)}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1">
          Target
          <select
            aria-describedby={selected ? selectedReferenceId : undefined}
            className={fieldClass}
            value={target ? targetId(target) : ""}
            onChange={(event) => {
              const id = event.currentTarget.value;
              const item = options?.items.find(({ target }) => targetId(target) === id);
              setSelection(item ? { id, label: item.label } : undefined);
            }}
          >
            <option value="">Select a target</option>
            {options?.items.map(({ target, label }) => (
              <option key={targetId(target)} value={targetId(target)}>
                {targetLabel(target, label)}
              </option>
            ))}
          </select>
        </label>
        {selected && (
          <p id={selectedReferenceId} className="wrap-anywhere">
            {targetLabel(selected.target, selected.label)}
          </p>
        )}
        <Button type="submit" className="w-fit" disabled={!agent || !target || pending}>
          Link agent session
        </Button>
      </form>
    </div>
  );
}

type ActivityTotals = MonitoringData["devices"][number]["activity"]["byAgentType"];

function ActivityTotalsList({ totals }: { totals: ActivityTotals }) {
  return (
    <ul className="grid gap-2">
      {totals.map(
        ({ agentType, sessions, observations, attentionEvents, observedMilliseconds }) => (
          <li key={agentType}>
            <strong>{agentType}</strong> · {sessions} {sessions === 1 ? "session" : "sessions"} ·{" "}
            {observations} {observations === 1 ? "observation" : "observations"} · {attentionEvents}{" "}
            {attentionEvents === 1 ? "attention event" : "attention events"}
            <ul className="ms-3 grid gap-1">
              {Object.entries(observedMilliseconds).map(([state, ms]) => (
                <li key={state}>
                  {statusLabels[state as keyof typeof statusLabels]} {(ms / 1000).toFixed(3)} s
                </li>
              ))}
            </ul>
          </li>
        ),
      )}
    </ul>
  );
}

type DeviceFilter = Pick<HerdrMonitoringQuery, "deviceId" | "deviceLimit">;

function DeviceAlerts({
  device,
  deviceFilter,
}: {
  device: MonitoringData["devices"][number];
  deviceFilter: DeviceFilter;
}) {
  return (
    <>
      {!!device.attention.length && (
        <ul aria-label="Herdr notifications" className="grid gap-2">
          {device.attention.map(({ receiptId, agentSessionId, agentType, observedAt }) => (
            <li key={`${receiptId}/${agentSessionId}`} className="rounded-md border p-2">
              <strong>Needs attention</strong>
              <p>
                {agentType} {agentSessionId.slice(0, 8)} · Observed Blocked
              </p>
              <time dateTime={observedAt}>{observedAt}</time>
            </li>
          ))}
        </ul>
      )}
      {device.attentionTruncated && <p>More attention alerts are available.</p>}
      {(device.newerAlertCursor || device.olderAlertCursor) && (
        <div className="flex flex-wrap gap-3">
          {device.newerAlertCursor && (
            <Link
              prefetch={false}
              href={{ query: { ...deviceFilter, newerAlerts: device.newerAlertCursor } }}
              className="underline"
            >
              Newer alerts
            </Link>
          )}
          {device.olderAlertCursor && (
            <Link
              prefetch={false}
              href={{ query: { ...deviceFilter, olderAlerts: device.olderAlertCursor } }}
              className="underline"
            >
              Older alerts
            </Link>
          )}
        </div>
      )}
    </>
  );
}

export function HerdrMonitoring({
  data,
  deviceFilter,
  apiPath,
}: {
  data: MonitoringData;
  deviceFilter: DeviceFilter;
  apiPath: string;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [refreshCount, setRefreshCount] = useState(0);
  const agents = data.devices.flatMap(({ id, streamId, coverage, readings, attention }) => {
    if (!streamId || coverage !== "current") return [];
    const listed = new Set(readings.map(({ agentSessionId }) => agentSessionId));
    const alertAgents = attention.filter(({ agentSessionId }) => !listed.has(agentSessionId));
    return [...readings, ...alertAgents].map(({ agentSessionId, agentType }) => {
      const agent = { deviceId: id, streamId, agentSessionId };
      return { agent, label: agentLabel(agent, agentType) };
    });
  });
  const labels = new Map(agents.map(({ agent, label }) => [agentKey(agent), label]));

  function refresh() {
    setRefreshCount((count) => count + 1);
    router.refresh();
  }

  async function change(input: HerdrLinkInput | string) {
    if (pending) return;
    const removing = typeof input === "string";
    const path = `${apiPath}/associations${removing ? `/${input}` : ""}`;
    setPending(true);
    setMessage("");
    try {
      const response = await fetch(path, {
        method: removing ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        redirect: "error",
        body: JSON.stringify(removing ? {} : input),
      });
      if (!response.ok) throw new Error();
      setMessage(removing ? "Link removed." : "Link saved.");
    } catch {
      setMessage(
        "The server did not confirm the change. Check the current observations and links.",
      );
    } finally {
      refresh();
      setPending(false);
    }
  }

  return (
    <>
      <Button type="button" variant="outline" className="w-fit" onClick={refresh}>
        Refresh observations
      </Button>
      <section className="grid gap-3" aria-labelledby="herdr-observations">
        <h2 id="herdr-observations" className="text-xl font-semibold">
          Device observations
        </h2>
        <p>
          Checked at <time dateTime={data.checkedAt}>{data.checkedAt}</time>
        </p>
        {!data.devices.length && (
          <p>
            {deviceFilter.deviceId !== undefined || deviceFilter.deviceLimit !== undefined
              ? "No matching device."
              : "No enrolled devices."}
          </p>
        )}
        {data.devices.map((device) => (
          <article
            key={device.id}
            className="grid min-w-0 gap-2 rounded-lg border p-3 wrap-anywhere"
          >
            <h3 className="font-semibold">Device {device.id}</h3>
            <p>
              Device freshness <strong>{freshnessLabels[device.freshness]}</strong>
            </p>
            <p>
              Observation coverage <strong>{coverageLabels[device.coverage]}</strong>
            </p>
            {device.lastHeartbeatAt && (
              <p>
                Accepted heartbeat{" "}
                <time dateTime={device.lastHeartbeatAt}>{device.lastHeartbeatAt}</time>
              </p>
            )}
            {device.readings.length ? (
              <ul className="grid gap-1">
                {device.readings.map((reading) => (
                  <li key={reading.agentSessionId}>
                    {reading.agentType} {reading.agentSessionId.slice(0, 8)} · Last observed{" "}
                    {statusLabels[reading.status]} ·{" "}
                    <time dateTime={reading.observedAt}>{reading.observedAt}</time>
                  </li>
                ))}
              </ul>
            ) : (
              <p>
                {device.coverage === "current"
                  ? "No agents observed in this stream."
                  : "Agent state unknown."}
              </p>
            )}
            {device.readingsTruncated && <p>Shows the first 256 observed agents.</p>}
            <DeviceAlerts device={device} deviceFilter={deviceFilter} />
            <details>
              <summary className="cursor-pointer">Recent observed activity</summary>
              <div className="mt-2 grid gap-2">
                <p>Last hour. Gaps and incomplete intervals can reduce coverage.</p>
                {device.activity.limited && <p>Shows activity from the latest 256 submissions.</p>}
                {device.activity.byAgentType.length ? (
                  <ActivityTotalsList totals={device.activity.byAgentType} />
                ) : (
                  <p>No observations in this window.</p>
                )}
                {device.activity.byProject.map(({ projectId, label, byAgentType }) => (
                  <div key={projectId} className="grid gap-1 border-s ps-3">
                    <strong>{label}</strong>
                    <ActivityTotalsList totals={byAgentType} />
                  </div>
                ))}
              </div>
            </details>
            <details>
              <summary className="cursor-pointer">Recent history</summary>
              {device.history.length ? (
                <ul className="mt-2 grid gap-1 border-s pl-3">
                  {device.history.map((item, index) => (
                    <li key={index}>
                      {item.kind === "observation" ? (
                        <>
                          {item.agentType} {item.agentSessionId.slice(0, 8)} · Stream{" "}
                          {item.streamId.slice(0, 8)} · Observed {statusLabels[item.status]} ·{" "}
                          <time dateTime={item.observedAt}>{item.observedAt}</time>
                        </>
                      ) : (
                        <>
                          {item.kind === "gap" ? "Observation gap" : "Baseline accepted"} ·{" "}
                          <time dateTime={item.receivedAt}>{item.receivedAt}</time>
                        </>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No recent activity.</p>
              )}
            </details>
          </article>
        ))}
      </section>
      <section className="grid gap-3" aria-labelledby="herdr-associations" aria-busy={pending}>
        <h2 id="herdr-associations" className="text-xl font-semibold">
          Agent links
        </h2>
        {!!agents.length && (
          <LinkForm
            agents={agents}
            apiPath={apiPath}
            refreshCount={refreshCount}
            pending={pending}
            onSave={(input) => void change(input)}
          />
        )}
        <p role="status">{message}</p>
        {data.associationsTruncated && <p>Shows the first 50 links and their project activity.</p>}
        {!data.associations.length && <p>No saved links.</p>}
        <ul className="grid gap-2" aria-label="Saved agent links">
          {data.associations.map(({ id, agent, target, label, archived }) => {
            const source = labels.get(agentKey(agent)) ?? agentLabel(agent);
            const destination = `${targetLabels[target.type]} · ${targetLabel(target, label)}`;
            return (
              <li key={id} className="grid min-w-0 gap-1 rounded-lg border p-3 wrap-anywhere">
                <span>{source}</span>
                <span>
                  {destination}
                  {archived ? " · Archived" : ""}
                </span>
                {!archived && (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-fit"
                    disabled={pending}
                    aria-label={`Remove link to ${destination} for ${source}`}
                    onClick={() => void change(id)}
                  >
                    Remove link
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}
