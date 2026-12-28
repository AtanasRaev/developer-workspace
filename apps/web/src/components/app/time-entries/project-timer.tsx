"use client";

import type { TeamTimerSnapshot, TimerSnapshot, UpdateTimerInput } from "@devws/contracts";
import { projectColors, projectIcons } from "@devws/contracts/project-mark";
import { ProjectId } from "@devws/contracts/project-values";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ProjectMark } from "@/components/ui/project-mark";
import { MutationFeedback, readIssueCode, SAVE_NO_SCRIPT } from "../resource-mutation";
import { BillableCheckbox } from "./billable-checkbox";
import { formatDuration, timerElapsedSeconds } from "./duration";

const conflictMessages = new Map([
  ["timer_stale", "The timer changed in another request. Check its current state."],
  ["timer_state", "This action is unavailable in the current timer state."],
  ["timer_request_key", "This request key is in use. Check the current timer state."],
  ["timer_clock", "The server clock moved back. Wait and try again."],
  ["overlap", "The timer would overlap a time entry. Check the entries before you try again."],
  ["timer_project_archived", "This project is archived. You cannot start a timer for it."],
  ["timer_revision_limit", "The timer has reached its revision limit."],
]);

interface TimerIssue {
  kind: "conflict" | "unknown";
  message: string;
}

// This page also accepts Team responses from the previous server.
type TeamState = Pick<
  TeamTimerSnapshot,
  "revision" | "state" | "projectId" | "projectName" | "projectColor" | "projectIcon"
>;

function readSnapshot(body: unknown, team: boolean): TimerSnapshot | TeamState {
  // Validate the response without loading an object schema that probes for eval.
  if (typeof body !== "object" || body === null || !("data" in body)) {
    throw new Error("Missing timer data.");
  }
  const data = body.data;
  if (typeof data !== "object" || data === null) throw new Error("Missing timer data.");
  const {
    revision,
    state,
    projectId,
    projectName,
    projectColor,
    projectIcon,
    runningSince,
    recordedSeconds,
    serverNow,
  } = data as Partial<Record<keyof TimerSnapshot, unknown>>;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
    throw new Error("Invalid timer revision.");
  }
  const display = {
    projectColor: projectColors.find((color) => color === projectColor) ?? null,
    projectIcon: projectIcons.find((icon) => icon === projectIcon) ?? null,
  };
  if (team) {
    if (state === "idle" && projectId === null && projectName === null) {
      return { revision, state, projectId, projectName, projectColor: null, projectIcon: null };
    }
    const project = ProjectId.safeParse(projectId);
    if (
      (state === "running" || state === "paused") &&
      project.success &&
      typeof projectName === "string"
    ) {
      return { revision, state, projectId: project.data, projectName, ...display };
    }
    throw new Error("Invalid timer state.");
  }
  if (
    typeof recordedSeconds !== "number" ||
    !Number.isSafeInteger(recordedSeconds) ||
    recordedSeconds < 0 ||
    typeof serverNow !== "string" ||
    !Number.isFinite(Date.parse(serverNow))
  ) {
    throw new Error("Invalid timer sample.");
  }
  const sample = { revision, serverNow };
  if (
    state === "idle" &&
    projectId === null &&
    projectName === null &&
    runningSince === null &&
    recordedSeconds === 0
  ) {
    return {
      ...sample,
      state,
      projectId,
      projectName,
      projectColor: null,
      projectIcon: null,
      runningSince,
      recordedSeconds,
    };
  }
  const project = ProjectId.safeParse(projectId);
  if (project.success && typeof projectName === "string") {
    const active = { ...sample, projectId: project.data, projectName, ...display, recordedSeconds };
    if (state === "paused" && runningSince === null) return { ...active, state, runningSince };
    if (
      state === "running" &&
      typeof runningSince === "string" &&
      Number.isFinite(Date.parse(runningSince))
    ) {
      return { ...active, state, runningSince };
    }
  }
  throw new Error("Invalid timer state.");
}

function hasElapsed(snapshot: TimerSnapshot | TeamState): snapshot is TimerSnapshot {
  return "serverNow" in snapshot;
}

function Elapsed({ snapshot }: { snapshot: TimerSnapshot }) {
  const [elapsedMs, setElapsedMs] = useState(0);
  const { runningSince } = snapshot;

  useEffect(() => {
    if (runningSince === null) return;
    const loadedAt = performance.now();
    const interval = window.setInterval(() => setElapsedMs(performance.now() - loadedAt), 250);
    return () => window.clearInterval(interval);
  }, [runningSince]);

  const seconds = timerElapsedSeconds(snapshot, elapsedMs);
  return <p className="text-sm tabular-nums">Elapsed work {formatDuration(seconds) || "0 s"}</p>;
}

export function ProjectTimer({
  workspaceId,
  projectId,
  archived,
  initial,
  team = false,
  canBill = true,
}: {
  workspaceId: string;
  projectId: string;
  archived: boolean;
  initial: TimerSnapshot | TeamTimerSnapshot;
  team?: boolean;
  canBill?: boolean;
}) {
  const router = useRouter();
  const busy = useRef(false);
  const [local, setLocal] = useState<TimerSnapshot | TeamState>();
  const [pending, setPending] = useState(false);
  const [retry, setRetry] = useState<UpdateTimerInput>();
  const [needsReload, setNeedsReload] = useState(false);
  const [issue, setIssue] = useState<TimerIssue | null>(null);
  const [billableRevision, setBillableRevision] = useState<number>();
  const snapshot = local && local.revision >= initial.revision ? local : initial;
  const billable = canBill && billableRevision === snapshot.revision;
  const active = snapshot.state !== "idle";
  const otherProject = active && snapshot.projectId !== projectId;
  // A project edit can refresh the display without changing the timer revision.
  const project =
    snapshot.revision === initial.revision && snapshot.projectId === initial.projectId
      ? initial
      : snapshot;
  const projectMark =
    project.projectId && project.projectName ? (
      <ProjectMark
        id={project.projectId}
        name={project.projectName}
        color={project.projectColor}
        icon={project.projectIcon}
      />
    ) : null;
  const projectsPath = `/app/workspaces/${workspaceId}/projects`;
  const apiPath = `/api/v1/workspaces/${workspaceId}/timer`;

  async function readCurrent() {
    const response = await fetch(apiPath, { credentials: "same-origin", cache: "no-store" });
    if (response.status === 401) {
      router.replace("/sign-in");
      return;
    }
    if (!response.ok) throw new Error("Timer read failed.");
    setLocal(readSnapshot(await response.json(), team));
    setBillableRevision(undefined);
    setNeedsReload(false);
    router.refresh();
  }

  async function execute(input?: UpdateTimerInput) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setIssue(null);
    try {
      if (!input) {
        await readCurrent();
        setRetry(undefined);
        return;
      }

      const response = await fetch(apiPath, {
        method: "PATCH",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      if (response.ok) {
        const updated = readSnapshot(await response.json(), team);
        setLocal(updated);
        setRetry(undefined);
        const sameTimer =
          (input.action === "pause" || input.action === "resume") &&
          updated.projectId === snapshot.projectId &&
          updated.revision === input.revision + 1;
        setBillableRevision(sameTimer && billable ? updated.revision : undefined);
        if (input.action === "stop") router.refresh();
      } else if (response.status === 401) {
        router.replace("/sign-in");
      } else if (response.status === 409) {
        const code = await readIssueCode(response);
        setRetry(undefined);
        setIssue({
          kind: "conflict",
          message:
            conflictMessages.get(code ?? "") ?? "Check the current timer state and try again.",
        });
        setNeedsReload(true);
        try {
          await readCurrent();
        } catch {
          // Keep the conflict and require a successful reload before the next change.
        }
      } else if ([400, 403, 404].includes(response.status)) {
        setRetry(undefined);
        setNeedsReload(true);
        setIssue({ kind: "conflict", message: "You cannot make this change. Reload the timer." });
      } else {
        throw new Error("Timer change was not confirmed.");
      }
    } catch {
      if (input) {
        setRetry(input);
        setIssue({
          kind: "unknown",
          message: "The server did not confirm the change. Retry to check the result.",
        });
      } else {
        setIssue({
          kind: retry ? "unknown" : "conflict",
          message: "Could not read the timer. Reload to try again.",
        });
      }
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  function change(action: UpdateTimerInput["action"]) {
    const base = { revision: snapshot.revision, requestKey: crypto.randomUUID() };
    if (action === "start") void execute({ ...base, action, projectId });
    else if (action === "stop") void execute({ ...base, action, billable });
    else void execute({ ...base, action });
  }

  const disabled = pending || needsReload;
  return (
    <section
      aria-labelledby="project-timer"
      aria-busy={pending}
      className="grid min-w-0 gap-3 rounded-lg border border-border p-4"
    >
      <h2 id="project-timer" tabIndex={-1} className="font-semibold">
        Project timer
      </h2>
      <noscript>
        <p className="text-sm">{SAVE_NO_SCRIPT}</p>
      </noscript>
      <p role="status" className="text-sm">
        {active
          ? snapshot.state === "running"
            ? "Timer running"
            : "Timer paused"
          : "No unfinished timer"}
        {pending ? ". Checking timer…" : "."}
      </p>
      {active ? (
        <div className="grid gap-1">
          {otherProject ? (
            <Link
              href={`${projectsPath}/${snapshot.projectId}${team ? "" : "/time-entries"}`}
              className="w-fit max-w-full text-sm wrap-anywhere underline underline-offset-4"
            >
              {projectMark}
            </Link>
          ) : (
            <p className="text-sm wrap-anywhere">{projectMark}</p>
          )}
          {otherProject ? (
            <p className="text-sm text-muted-foreground">
              Stop this timer before you start another.
            </p>
          ) : null}
          {!team && hasElapsed(snapshot) ? (
            <Elapsed key={`${snapshot.revision}-${snapshot.serverNow}`} snapshot={snapshot} />
          ) : null}
        </div>
      ) : null}
      <MutationFeedback
        issue={issue}
        reloadLabel="Reload timer"
        onReload={() => void execute()}
        pending={pending}
      />
      {active && canBill ? (
        <div className="grid gap-1">
          <BillableCheckbox
            checked={retry?.action === "stop" ? retry.billable === true : billable}
            disabled={disabled || retry !== undefined}
            onChange={(checked) => setBillableRevision(checked ? snapshot.revision : undefined)}
            describedBy="timer-billing-hint"
          />
          <p id="timer-billing-hint" className="text-sm text-muted-foreground">
            This choice applies to all intervals that Stop timer saves.
          </p>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {retry ? (
          <>
            <Button type="button" disabled={pending} onClick={() => void execute(retry)}>
              Retry timer change
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => void execute()}
            >
              Reload timer
            </Button>
          </>
        ) : active ? (
          <>
            {snapshot.state === "running" ? (
              <Button type="button" disabled={disabled} onClick={() => change("pause")}>
                Pause timer
              </Button>
            ) : (
              <Button type="button" disabled={disabled} onClick={() => change("resume")}>
                Resume timer
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => change("stop")}
            >
              Stop timer
            </Button>
          </>
        ) : !archived ? (
          <Button type="button" disabled={disabled} onClick={() => change("start")}>
            Start timer
          </Button>
        ) : null}
      </div>
    </section>
  );
}
