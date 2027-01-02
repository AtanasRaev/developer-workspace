"use client";
import type {
  ConnectionStatus,
  GitHubRepositoryState,
  GitHubRepositoryResult,
} from "@devws/contracts";
import { useEffect, useRef, useState } from "react";
import { status as repositoryStatus } from "../github/status";
import { ConnectionLabel, stateColor } from "./connection-label";
import { request } from "../github/request";
import {
  connectionsChanged,
  statusChanges,
  repositoryChanged,
  useConnectionChange,
  snapshots,
  type Snapshot,
} from "@/lib/api/connection-status";
import { Menu } from "@/components/ui/menu";
import { Button } from "@/components/ui/button";

const batchSize = 20;

type GitHub = ConnectionStatus["github"];
type Row = GitHub["connections"][number];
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

export async function checkRows(rows: Row[], signal: AbortSignal, changed?: (id: string) => void) {
  const queue = rows.slice(0, batchSize);
  const errors = new Set<string>();
  async function worker() {
    while (!signal.aborted && queue.length) {
      const { projectId, workspaceId } = queue.shift()!;
      try {
        const path =
          "/api/v1/workspaces/" + workspaceId + "/projects/" + projectId + "/github-repository";
        const options = { signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) };
        const { data } = await request<GitHubRepositoryState>(path, options);
        if (signal.aborted || (!data.canVerify && !data.capabilities?.canCheck)) throw new Error();
        const { data: result } = await request<GitHubRepositoryResult>(path, {
          ...options,
          method: "POST",
          body: { action: "check", revision: data.revision },
        });
        if (!signal.aborted && result.state && repositoryChanged(data, result.state))
          changed?.(projectId);
      } catch {
        errors.add(projectId);
      }
    }
  }
  await Promise.all([worker(), worker()]);
  return errors;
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
  const [open, setOpen] = useState(false);
  const [devicesOpen, setDevicesOpen] = useState(false);
  const active = useRef<AbortController | null>(null);
  const batch = useRef<AbortController | null>(null);
  const previous = useRef<ConnectionStatus>(undefined);
  const reported = useRef(new Set<string>());
  const github = status?.github;
  const rows = github?.connections;
  const eligible = candidates(rows ?? []);
  async function refresh(id?: string) {
    active.current?.abort();
    if (document.hidden) return;
    const controller = (active.current = new AbortController());
    const marker = document.getElementById("page-account");
    const result = await read(id, controller.signal).catch(() => null);
    if (controller.signal.aborted || !marker?.isConnected) return;
    const data = result?.data ?? null;
    if (data) {
      if (previous.current) {
        const { projects, devices } = statusChanges(previous.current, data);
        const changed = projects.filter((id) => !reported.current.has(id));
        if (changed.length || devices) connectionsChanged("bar", changed, devices);
      }
      reported.current.clear();
      previous.current = data;
    }
    const cache = snapshots.get(marker) ?? new Map<string | undefined, Snapshot>();
    cache.set(id, { time: Date.now(), data });
    snapshots.set(marker, cache);
    setStatus(data);
  }
  useConnectionChange("bar", () => {
    previous.current = undefined;
    setStatus(undefined);
    if (!batch.current) void refresh(workspaceId);
  });
  useEffect(() => {
    function update() {
      if (!batch.current) void refresh(workspaceId);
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
    previous.current = saved?.data ?? undefined;
    if (saved && Date.now() - saved.time < 60000) setStatus(saved.data);
    else update();
    let interval = setInterval(update, 60000);
    function visible() {
      clearInterval(interval);
      setStatus(undefined);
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
  function toggle(github: boolean, expanded: boolean) {
    (github ? setOpen : setDevicesOpen)(expanded);
    if (!expanded) return;
    setStatus(undefined);
    void refresh(workspaceId);
  }

  async function check(event: React.MouseEvent<HTMLButtonElement>) {
    if (batch.current) return;
    // Keep Escape inside the disclosure when the action becomes disabled or disappears.
    event.currentTarget.closest<HTMLElement>('[role="group"]')?.focus({ preventScroll: true });
    const controller = (batch.current = new AbortController());
    active.current?.abort();
    setChecking(eligible.slice(0, batchSize));
    const failed = await checkRows(eligible, controller.signal, (id) => {
      reported.current.add(id);
      connectionsChanged("bar", [id]);
    });
    if (controller.signal.aborted) return;
    setStatus(undefined);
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
        onToggle={(expanded) => toggle(isGithub, expanded)}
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
                <Button disabled={checking.length > 0} onClick={check}>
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
              const pending = checking.some((r) => r.projectId === row.projectId);
              return (
                <a
                  key={row.projectId}
                  href={
                    "/app/workspaces/" + row.workspaceId + "/projects/" + row.projectId + "/github"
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
