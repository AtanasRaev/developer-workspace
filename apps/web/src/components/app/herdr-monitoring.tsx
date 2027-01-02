"use client";

import { apiFetch } from "@/lib/api/client";
import type {
  HerdrMonitoring as HerdrMonitoringData,
  HerdrTargetOptions,
  HerdrLinkInput,
} from "@devws/contracts/herdr-monitoring";
import {
  herdrTargetIdSeparator,
  herdrTargetSearchMaxLength,
} from "@devws/contracts/herdr-target-values";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { useHydrated } from "./use-hydrated";
import { useLeaveWarning } from "./work-history/use-leave-warning";
import { isId } from "./directory-read";
import { useWorkspaceDenial } from "./workspace-access";
import { HerdrObservations } from "./herdr-observations";
import { AgentTabs } from "./herdr-navigation";
import { useHerdrRefresh, type LiveProps } from "./use-herdr-refresh";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  agentKey,
  agentLabel,
  linkableAgents,
  removeLinkName,
  shortTargetId,
} from "./herdr-agent-labels";
import { formatHerdrTimestamp, workSessionLabel, workSessionText } from "./herdr-format";

const targetLabels = { project: "Project", task: "Task", workSession: "Work session" };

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
  fixed,
  apiPath,
  refreshCount,
  pending,
  onSave,
}: {
  fixed?: Agent | null;
  agents: { agent: Agent; label: string }[];
  apiPath: string;
  refreshCount: number;
  pending: boolean;
  onSave: (input: HerdrLinkInput) => void;
}) {
  const denied = useWorkspaceDenial();
  const ready = useHydrated();
  const [agentId, setAgentId] = useState("");
  const [type, setType] = useState<TargetType>("project");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState({ search: "", page: 1, requested: false });
  const [result, setResult] = useState<{ refreshCount: number; options?: HerdrTargetOptions }>();
  const [selection, setSelection] = useState<{ id: string; label: string }>();
  useLeaveWarning(fixed !== undefined && !!search);
  const selectedReferenceId = useId();

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ type, search: query.search, page: String(query.page) });
    async function load() {
      try {
        const response = await apiFetch(`${apiPath}/targets?${params}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (await denied(response, controller.signal)) return;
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
  }, [apiPath, type, query, refreshCount, denied]);

  function searchPage(nextSearch: string, page: number) {
    if (nextSearch.trim().length > herdrTargetSearchMaxLength || page > 10000) return;
    setResult(undefined);
    setSelection(undefined);
    setQuery({ search: nextSearch.trim(), page, requested: true });
  }

  const agent =
    fixed === undefined ? agents.find(({ agent }) => agentKey(agent) === agentId)?.agent : fixed;
  const currentResult = !pending && result?.refreshCount === refreshCount ? result : undefined;
  const options = currentResult?.options;
  const error = currentResult && !options;
  const selected = options?.items.find(
    ({ target, label }) => targetId(target) === selection?.id && label === selection.label,
  );
  const target = selected?.target;

  return (
    <div
      ref={restoreSectionFocus}
      className="grid min-w-0 gap-4 rounded-xl border bg-card p-4 text-sm"
    >
      <form
        autoComplete="off"
        className="grid min-w-0 gap-3 sm:grid-cols-[1fr_1.5fr_auto] sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          searchPage(search, 1);
        }}
      >
        <label className="grid min-w-0 gap-1.5 font-medium">
          Target type
          <Select
            disabled={!ready}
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
          </Select>
        </label>
        <label className="grid min-w-0 gap-1.5 font-medium">
          Find target
          <Input
            disabled={!ready}
            type="search"
            aria-invalid={search.trim().length > herdrTargetSearchMaxLength}
            value={search}
            onChange={(event) => setSearch(event.currentTarget.value)}
          />
          {search.trim().length > herdrTargetSearchMaxLength && (
            <span role="alert">Use up to {herdrTargetSearchMaxLength} characters.</span>
          )}
        </label>
        <Button type="submit" disabled={!ready} variant="outline" className="w-fit">
          Search
        </Button>
      </form>
      {error && (
        <p role={query.requested ? "alert" : undefined}>
          Could not load targets. Select Search to try again.
        </p>
      )}
      {!error && !options && <p role={query.requested ? "status" : undefined}>Loading targets…</p>}
      {options && !options.items.length && (
        <p role={query.requested ? "status" : undefined}>No active targets found.</p>
      )}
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
            disabled={!options.hasMore || query.page >= 10000}
            onClick={() => searchPage(query.search, query.page + 1)}
          >
            Next targets
          </Button>
        </div>
      )}
      <form
        autoComplete="off"
        className={
          fixed
            ? "grid min-w-0 gap-3 sm:grid-cols-[1fr_auto] sm:items-end"
            : "grid min-w-0 gap-3 sm:grid-cols-[1fr_1.5fr_auto] sm:items-end"
        }
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending && agent && target) onSave({ agent, target });
        }}
      >
        {fixed === undefined && (
          <label className="grid min-w-0 gap-1.5 font-medium">
            Agent session
            <Select
              disabled={!ready}
              value={agentId}
              onChange={(event) => setAgentId(event.currentTarget.value)}
            >
              <option value="">Select an agent session</option>
              {agentId && !agent && <option value={agentId}>Unavailable</option>}
              {agents.map(({ agent, label }) => (
                <option key={agentKey(agent)} value={agentKey(agent)}>
                  {label}
                </option>
              ))}
            </Select>
          </label>
        )}
        <label className="grid min-w-0 gap-1.5 font-medium">
          Target
          <Select
            aria-describedby={selected ? selectedReferenceId : undefined}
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
          </Select>
        </label>
        {selected && (
          <p id={selectedReferenceId} className="wrap-anywhere sm:order-last sm:col-span-full">
            <TargetReference target={selected.target} label={selected.label} />
          </p>
        )}
        <Button
          type="submit"
          className="w-fit aria-disabled:bg-muted aria-disabled:text-muted-foreground"
          disabled={!ready}
          aria-disabled={!agent || !target || pending}
        >
          Link agent session
        </Button>
      </form>
    </div>
  );
}

export function HerdrMonitoring(props: LiveProps) {
  const { workspaceId, query: deviceFilter } = props;
  const { page, unread, stale, pending, refresh, refreshCount, changeLink } =
    useHerdrRefresh(props);
  const { data } = page;
  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-6 [overflow-anchor:none]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-title font-semibold tracking-tight">AI agents</h1>
        <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground">
          <p className={stale ? "text-warning" : undefined}>
            {stale && "Data are old. "}Checked at{" "}
            <time dateTime={data.checkedAt}>{formatHerdrTimestamp(data.checkedAt)}</time>
          </p>
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => refresh()}
            aria-label="Refresh observations"
          >
            Refresh
          </Button>
        </div>
      </div>
      <AgentTabs workspaceId={workspaceId} unread={unread} />
      <HerdrObservations {...page} workspaceId={workspaceId} deviceFilter={deviceFilter} />
      <AgentLinks
        workspaceId={workspaceId}
        {...page}
        pending={pending}
        changeLink={changeLink}
        refreshCount={refreshCount}
      />
    </main>
  );
}

export function restoreSectionFocus(node: HTMLElement | null) {
  if (!node) return;
  return () => {
    if (node.contains(document.activeElement))
      node.closest("section")?.querySelector("h2")?.focus({ preventScroll: true });
  };
}

export function AgentLinks({
  workspaceId,
  data,
  linkAgentTypes,
  refreshCount,
  pending,
  changeLink,
  fixed,
}: {
  workspaceId: string;
  data: Pick<HerdrMonitoringData, "devices" | "associations" | "associationsTruncated">;
  linkAgentTypes: Record<string, string>;
  fixed?: Agent | null;
} & Pick<ReturnType<typeof useHerdrRefresh>, "refreshCount" | "pending" | "changeLink">) {
  const apiPath = `/api/v1/workspaces/${workspaceId}/herdr-monitoring`;
  const denied = useWorkspaceDenial();
  const [message, setMessage] = useState("");
  const live = fixed === undefined;
  const notice = useRef<HTMLParagraphElement>(null);
  const agents = linkableAgents(data.devices);
  const [hasForm, setHasForm] = useState(!!agents.length);
  if (!hasForm && agents.length) setHasForm(true);
  useLayoutEffect(() => {
    if (message) {
      if (!live && message === "Link removed.")
        document.getElementById("herdr-associations")?.focus({ preventScroll: true });
      else notice.current?.focus();
    }
  }, [message, live]);

  async function change(input: HerdrLinkInput | string) {
    if (pending) return;
    const removing = typeof input === "string";
    const path = `${apiPath}/associations${removing ? `/${input}` : ""}`;
    const signal = AbortSignal.timeout(30000);
    setMessage("");
    try {
      const response = await apiFetch(path, {
        method: removing ? "DELETE" : "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        redirect: "error",
        signal,
        body: JSON.stringify(removing ? {} : input),
      });
      if (await denied(response, signal)) return;
      if (response.status !== (removing ? 200 : 201)) throw new Error();
      const result = await response.json();
      if (result.error || !isId(result.data?.id) || (removing && input !== result.data.id))
        throw new Error();
      setMessage(removing ? "Link removed." : "Link saved.");
    } catch {
      setMessage(
        "The server did not confirm the change. Check the current observations and links.",
      );
    }
  }

  return (
    <section className="grid gap-3" aria-labelledby="herdr-associations" aria-busy={pending}>
      <h2 id="herdr-associations" tabIndex={-1} className="text-xl font-semibold">
        Agent links
      </h2>
      {(fixed === undefined ? hasForm : !!fixed) && (
        <LinkForm
          fixed={fixed}
          agents={agents}
          apiPath={apiPath}
          refreshCount={refreshCount}
          pending={pending}
          onSave={(input) => void changeLink(() => change(input))}
        />
      )}
      <p ref={notice} tabIndex={-1} className="empty:hidden">
        {message}
      </p>
      {data.associationsTruncated && <p>Shows the first 50 links and their project activity.</p>}
      {!data.associations.length && <p>No saved links.</p>}
      <ul className="grid min-w-0 gap-3" aria-label="Saved agent links">
        {data.associations.map(({ id, agent, target, label, archived, origin, firstStreamId }) => {
          const source = agentLabel(
            typeof firstStreamId === "string" ? { ...agent, streamId: firstStreamId } : agent,
            linkAgentTypes[id],
          );
          const destination = `${targetLabels[target.type]} · ${target.type === "workSession" ? workSessionText(label) : label}`;
          return (
            <li
              key={id}
              className="grid min-w-0 gap-1 rounded-xl border bg-card p-4 text-sm wrap-anywhere sm:grid-cols-[1fr_1.5fr_auto] sm:items-center sm:gap-4"
            >
              <span>
                {source}
                {typeof origin === "string" &&
                  (origin === "automatic" ? " · Automatic" : " · Manual")}
              </span>
              <span>
                {targetLabels[target.type]} · <TargetReference target={target} label={label} />
                {archived ? " · Archived" : ""}
              </span>
              {!archived && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-fit"
                  aria-disabled={pending}
                  ref={fixed === undefined ? undefined : restoreSectionFocus}
                  data-remove-link=""
                  aria-label={removeLinkName(destination, targetId(target), source)}
                  onClick={() => !pending && void changeLink(() => change(id))}
                >
                  Remove link
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
