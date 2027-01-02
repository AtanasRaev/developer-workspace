"use client";
import type { ConnectionStatus, GitHubRepositoryState } from "@devws/contracts";
import { useEffect, useRef, useState } from "react";
import { status as repositoryStatus } from "../github/status";
import { ConnectionLabel, stateColor } from "./connection-label";
import { request } from "../github/request";
import { Menu } from "@/components/ui/menu";
import { Button } from "@/components/ui/button";

const batchSize = 20;

type GitHub = ConnectionStatus["github"];
type Row = GitHub["connections"][number];
// Back and Forward can reuse a page in the same document. Keep the last
// completed read with that document's account marker, separately for each scope.
type Snapshot = { time: number; data: ConnectionStatus | null };
const snapshots = new WeakMap<Element, Map<string | undefined, Snapshot>>();
const statusPath = "/api/v1/connection-status";
function read(id: string | undefined, signal: AbortSignal) {
  return request<ConnectionStatus>(statusPath + (id ? "?workspaceId=" + id : ""), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
}

export function candidates(rows: Row[]) {
  return rows
    .filter((r) => r.canCheck && r.state === "unknown")
    .sort((a, b) => (a.verifiedAt ?? "").localeCompare(b.verifiedAt ?? ""));
}
export function summary(data: ConnectionStatus | null | undefined, github: boolean) {
  if (!data) return data === null ? "Unknown" : "Checking";
  if (github) {
    const { total, problems, unknown } = data.github;
    if (problems) return problems === 1 ? "1 problem" : problems + " problems";
    return unknown ? "Unknown" : total ? "Connected" : "Not connected";
  }
  const { total, online } = data.herdr;
  if (!total) return "Not connected";
  if (!online) return "Offline";
  return online === total ? "Connected" : online + " / " + total + " online";
}

const problems: Record<NonNullable<Row["reason"]>, string> = {
  access_lost: repositoryStatus.access_lost,
  binding_changed: repositoryStatus.binding_changed,
  permission_missing: "Missing permission",
  installation_removed: "Installation removed",
  installation_suspended: "Installation suspended",
  repository_removed: "Repository access removed",
  repository_deleted: "Repository deleted",
  repository_transferred: "Repository transferred",
  visibility_changed: "Visibility changed",
  role_lost: "Role no longer permits access",
  owner_changed: "Team Owner changed",
  access_denied: "Access denied",
};

export function problemText(reason: Row["reason"]) {
  return reason && Object.hasOwn(problems, reason) ? problems[reason] : "Needs attention";
}

function State({ text, time, problem }: { text: string; time: string | null; problem?: boolean }) {
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 text-xs">
      <span className="flex items-center gap-1.5">
        <span
          aria-hidden
          className={"size-[7px] shrink-0 rounded-full " + stateColor(text, problem)}
        />
        {text}
      </span>
      {time && (
        <>
          <span aria-hidden className="text-muted-foreground">
            ·
          </span>
          <span className="sr-only">, </span>
          {checked(time)}
        </>
      )}
    </span>
  );
}

function checked(value: string) {
  const date = new Date(value);
  const today = date.toDateString() === new Date().toDateString();
  return (
    <time className="text-muted-foreground" dateTime={value}>
      Checked{" "}
      {date.toLocaleString("en-GB", {
        dateStyle: today ? undefined : "medium",
        timeStyle: "short",
      })}
    </time>
  );
}

// The cross-workspace list contains project IDs only. Its first 50 projects
// are also in the first 50 of their own workspace, in the same order.
async function resolve(rows: Row[], signal: AbortSignal) {
  const links = new Map<string, string>();
  const query = new URLSearchParams({ limit: "100" });
  do {
    const { data, pagination } = await request<{ id: string }[]>("/api/v1/workspaces?" + query, {
      signal,
    });
    for (const { id } of data) {
      const scoped = await read(id, signal);
      for (const row of scoped.data.github.connections) links.set(row.projectId, id);
      if (rows.every((row) => links.has(row.projectId))) return links;
    }
    if (!pagination?.nextCursor) break;
    query.set("cursor", pagination.nextCursor);
  } while (!signal.aborted);
  return links;
}

export async function checkRows(
  rows: Row[],
  workspace: (id: string) => string | undefined,
  signal: AbortSignal,
) {
  const queue = rows.slice(0, batchSize);
  const errors = new Set<string>();
  async function worker() {
    while (!signal.aborted && queue.length) {
      const { projectId } = queue.shift()!;
      try {
        const id = workspace(projectId);
        if (!id) throw new Error();
        const path = "/api/v1/workspaces/" + id + "/projects/" + projectId + "/github-repository";
        const options = { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) };
        const { data } = await request<GitHubRepositoryState>(path, options);
        if (signal.aborted || (!data.canVerify && !data.capabilities?.canCheck)) throw new Error();
        await request(path, {
          ...options,
          method: "POST",
          body: { action: "check", revision: data.revision },
        });
      } catch {
        errors.add(projectId);
      }
    }
  }
  await Promise.all([worker(), worker()]);
  return errors;
}

// A background read can also remove the focused action.
function checkButton(button: HTMLButtonElement | null) {
  if (!button) return;
  return () => {
    if (document.activeElement === button)
      button.closest<HTMLElement>('[role="group"]')?.focus({ preventScroll: true });
  };
}

function rowsResolved(links: Map<string, string> | undefined, rows: Row[] | undefined) {
  return rows?.every((row) => links?.has(row.projectId));
}

export default function Connections({
  workspaceId,
  personal,
  showHerdr,
}: {
  workspaceId?: string;
  personal?: string;
  showHerdr: boolean;
}) {
  const [status, setStatus] = useState<ConnectionStatus | null>();
  const [errors, setErrors] = useState(new Set<string>());
  const [checking, setChecking] = useState<Row[]>([]);
  const [links, setLinks] = useState<Map<string, string>>();
  const [open, setOpen] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const resolved = rowsResolved(links, status?.github.connections);
  const active = useRef<AbortController | null>(null);
  const batch = useRef<AbortController | null>(null);
  const github = status?.github;
  const rows = github?.connections;
  const eligible = candidates(rows ?? []);
  const scope = (id: string) => workspaceId ?? links?.get(id);
  async function refresh(id?: string) {
    active.current?.abort();
    const controller = (active.current = new AbortController());
    const marker = document.getElementById("page-account");
    const result = await read(id, controller.signal).catch(() => null);
    if (controller.signal.aborted || !marker?.isConnected) return;
    const data = result?.data ?? null;
    const cache = snapshots.get(marker) ?? new Map<string | undefined, Snapshot>();
    cache.set(id, { time: Date.now(), data });
    snapshots.set(marker, cache);
    setStatus(data);
  }
  useEffect(() => {
    function update() {
      if (!document.hidden && !batch.current) void refresh(workspaceId);
    }
    function cancel() {
      active.current?.abort();
      batch.current?.abort();
    }
    function restore(event: PageTransitionEvent) {
      if (!event.persisted) return;
      batch.current = null;
      setChecking([]);
      visible();
    }
    const marker = document.getElementById("page-account");
    const saved = marker && snapshots.get(marker)?.get(workspaceId);
    if (saved && Date.now() - saved.time < 60000) setStatus(saved.data);
    else update();
    let interval = setInterval(update, 60000);
    function visible() {
      clearInterval(interval);
      update();
      interval = setInterval(update, 60000);
    }
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("pagehide", cancel);
    window.addEventListener("pageshow", restore);
    return () => {
      cancel();
      clearInterval(interval);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("pagehide", cancel);
      window.removeEventListener("pageshow", restore);
    };
  }, [workspaceId]);
  useEffect(() => {
    if (!open || workspaceId || resolved || !rows?.length) return;
    const controller = new AbortController();
    resolve(rows, controller.signal)
      .catch(() => new Map<string, string>())
      .then((map) => {
        if (!controller.signal.aborted) setLinks(map);
      });
    return () => controller.abort();
  }, [open, workspaceId, resolved, rows]);

  async function check(event: React.MouseEvent<HTMLButtonElement>) {
    if (batch.current) return;
    // Keep Escape inside the disclosure when the action becomes disabled or disappears.
    event.currentTarget.closest<HTMLElement>('[role="group"]')?.focus({ preventScroll: true });
    const controller = (batch.current = new AbortController());
    active.current?.abort();
    setChecking(eligible.slice(0, batchSize));
    const failed = await checkRows(eligible, scope, controller.signal);
    if (controller.signal.aborted) return;
    await refresh(workspaceId);
    if (controller.signal.aborted) return;
    setErrors(failed);
    batch.current = null;
    setChecking([]);
  }
  function list(isGithub: boolean) {
    const text = summary(status, isGithub);
    const name = isGithub ? "GitHub" : "Herdr";
    return (
      <Menu
        key={name}
        label={name + " connections"}
        onToggle={isGithub ? setOpen : setDevicesOpen}
        summary={
          <summary className="flex min-h-9 cursor-pointer list-none items-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ConnectionLabel github={isGithub} text={text} />
          </summary>
        }
      >
        <strong>
          {name} · {text}
        </strong>
        {isGithub && open && github && (
          <>
            {eligible.length > 0 && (
              <div className="grid">
                <Button
                  ref={checkButton}
                  disabled={
                    checking.length > 0 ||
                    eligible.slice(0, batchSize).some((r) => !scope(r.projectId))
                  }
                  onClick={check}
                >
                  Check now
                </Button>
              </div>
            )}
            {github.checkableUnknown > batchSize && (
              <div role="status">{github.checkableUnknown} left to check</div>
            )}
            {github.checkableUnknown > eligible.length && (
              <p>
                {github.checkableUnknown - eligible.length} more: check them on their project page.
              </p>
            )}
            {github.connections.map((row) => {
              const id = scope(row.projectId);
              const pending = checking.some((r) => r.projectId === row.projectId);
              return (
                <a
                  key={row.projectId}
                  href={
                    id
                      ? "/app/workspaces/" + id + "/projects/" + row.projectId + "/github"
                      : undefined
                  }
                >
                  <span>
                    <bdi className="block font-medium">
                      {row.name}
                      {github.connections.some(
                        (other) => other !== row && other.name === row.name,
                      ) && " · " + row.projectId.slice(-8)}
                    </bdi>
                    <State
                      time={row.verifiedAt}
                      problem={row.state === "problem" && !pending}
                      text={
                        pending
                          ? "Checking"
                          : row.state === "works"
                            ? "Connected"
                            : row.state === "problem"
                              ? problemText(row.reason)
                              : "Unknown"
                      }
                    />
                    {!pending && row.state === "unknown" && errors.has(row.projectId) && (
                      <span className="block">Check failed. Try again.</span>
                    )}
                    {!id && links && <span className="block">Project unavailable</span>}
                  </span>
                </a>
              );
            })}
            {github.total > github.connections.length && (
              <p>
                {github.total - github.connections.length} more connections. See their project
                pages.
              </p>
            )}
          </>
        )}
        {!isGithub && devicesOpen && status && (
          <>
            {status.herdr.devices.map((d) => (
              <a
                key={d.id}
                href={
                  "/app/workspaces/" + (workspaceId ?? personal) + "/herdr-devices#device-" + d.id
                }
              >
                <span>
                  <bdi className="block font-medium">{d.name || "Device"}</bdi>
                  <State text={d.online ? "Connected" : "Offline"} time={d.lastHeartbeatAt} />
                </span>
              </a>
            ))}
            {status.herdr.total > status.herdr.devices.length && (
              <p>{status.herdr.total - status.herdr.devices.length} more. See Devices.</p>
            )}
          </>
        )}
      </Menu>
    );
  }
  return (
    <div className="connection-status flex gap-3">
      {list(true)}
      {showHerdr && list(false)}
    </div>
  );
}
