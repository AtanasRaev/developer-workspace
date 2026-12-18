"use client";

import type {
  HerdrTargetOptions,
  HerdrLinkInput,
  HerdrMonitoring as MonitoringData,
} from "@devws/contracts/herdr-monitoring";
import {
  herdrTargetIdSeparator,
  herdrTargetSearchMaxLength,
} from "@devws/contracts/herdr-target-values";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { agentKey, agentLabel, removeLinkName, shortTargetId } from "./herdr-agent-labels";
import { formatHerdrTimestamp } from "./herdr-format";

const targetLabels = { project: "Project", task: "Task", workSession: "Work session" };
const fieldClass = "w-full min-w-0 rounded-md border border-input bg-background px-2 py-1";

type Agent = HerdrLinkInput["agent"];
type Target = HerdrLinkInput["target"];
type TargetType = Target["type"];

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

function workSessionLabel(label: string) {
  // The target API returns the project name followed by the ISO stop time.
  const separator = label.lastIndexOf(" / ");
  const timestamp = label.slice(separator + 3);
  return { project: label.slice(0, separator), timestamp };
}

function workSessionText(label: string) {
  const { project, timestamp } = workSessionLabel(label);
  return `${project} / ${formatHerdrTimestamp(timestamp)}`;
}

function targetLabel(target: Target, label: string) {
  if (target.type === "workSession") {
    return `${workSessionText(label)} · ID ${shortTargetId(target.workSessionId)}`;
  }
  return `${label}${herdrTargetIdSeparator}${targetId(target)}`;
}

function TargetReference({ target, label }: { target: Target; label: string }) {
  if (target.type !== "workSession") return targetLabel(target, label);
  const { project, timestamp } = workSessionLabel(label);
  return (
    <>
      {project} / <time dateTime={timestamp}>{formatHerdrTimestamp(timestamp)}</time> · ID{" "}
      {shortTargetId(target.workSessionId)}
    </>
  );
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
            <TargetReference target={selected.target} label={selected.label} />
          </p>
        )}
        <Button type="submit" className="w-fit" disabled={!agent || !target || pending}>
          Link agent session
        </Button>
      </form>
    </div>
  );
}

export function HerdrMonitoring({
  data,
  apiPath,
  linkAgentTypes,
  children,
}: {
  data: Pick<MonitoringData, "associations" | "associationsTruncated"> & {
    devices: Pick<
      MonitoringData["devices"][number],
      "id" | "streamId" | "coverage" | "readings" | "attention"
    >[];
  };
  apiPath: string;
  linkAgentTypes: Record<string, string>;
  children: ReactNode;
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
      {children}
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
            const source = labels.get(agentKey(agent)) ?? agentLabel(agent, linkAgentTypes[id]);
            const destination = `${targetLabels[target.type]} · ${target.type === "workSession" ? workSessionText(label) : label}`;
            return (
              <li key={id} className="grid min-w-0 gap-1 rounded-lg border p-3 wrap-anywhere">
                <span>{source}</span>
                <span>
                  {targetLabels[target.type]} · <TargetReference target={target} label={label} />
                  {archived ? " · Archived" : ""}
                </span>
                {!archived && (
                  <Button
                    type="button"
                    variant="outline"
                    className="w-fit"
                    disabled={pending}
                    aria-label={removeLinkName(destination, targetId(target), source)}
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
