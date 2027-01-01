import { apiFetch, returnCheck, withReturnCheck } from "@/lib/api/client";
import type {
  SetTimerDetailsInput,
  TeamTimerSnapshot,
  TimerSnapshot,
  UpdateTimerInput,
} from "@devws/contracts";
import { WORK_DESCRIPTION_LIMIT } from "@devws/contracts/work-description-values";
import { projectColors, projectIcons } from "@devws/contracts/project-mark";
import { useRouter } from "next/navigation";
import { useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import { isId } from "../directory-read";
import { AccessDenied } from "../workspace-access";
import { workspaceDenied } from "../projects/workspace-denied";
import { timerElapsedSeconds } from "./duration";
import { ProjectArchive } from "./project-entry";
import { readIssueCode } from "../resource-mutation";

const conflictMessages = new Map([
  ["task_archived", "This task is archived. Choose another task or remove it."],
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

export function readSnapshot(
  body: unknown,
  legacyTeam: boolean,
  requireDetails = false,
): TimerSnapshot | TeamState {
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
    task,
    description,
  } = data as Partial<Record<keyof TimerSnapshot, unknown>>;
  if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 0) {
    throw new Error("Invalid timer revision.");
  }
  const display = {
    projectColor: projectColors.find((color) => color === projectColor) ?? null,
    projectIcon: projectIcons.find((icon) => icon === projectIcon) ?? null,
  };
  if (legacyTeam) {
    if (state === "idle" && projectId === null && projectName === null) {
      return { revision, state, projectId, projectName, projectColor: null, projectIcon: null };
    }
    if (
      (state === "running" || state === "paused") &&
      isId(projectId) &&
      typeof projectName === "string"
    ) {
      return { revision, state, projectId, projectName, ...display };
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
  if (requireDetails && (task === undefined || description === undefined))
    throw new Error("Missing timer details.");
  if (description != null && typeof description !== "string")
    throw new Error("Invalid description.");
  function readTask(value: unknown) {
    if (value == null) return null;
    if (
      typeof value !== "object" ||
      !("id" in value) ||
      !isId(value.id) ||
      !("title" in value) ||
      typeof value.title !== "string"
    )
      throw new Error("Invalid task.");
    return { id: value.id, title: value.title };
  }
  const sample = { revision, serverNow, task: readTask(task), description: description ?? null };
  if (
    state === "idle" &&
    projectId === null &&
    projectName === null &&
    runningSince === null &&
    recordedSeconds === 0 &&
    !sample.task &&
    sample.description === null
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
  if (isId(projectId) && typeof projectName === "string") {
    const active = { ...sample, projectId, projectName, ...display, recordedSeconds };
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

export function hasElapsed(snapshot: TimerSnapshot | TeamState): snapshot is TimerSnapshot {
  return "serverNow" in snapshot;
}

type Change = UpdateTimerInput | ({ action: "details" } & SetTimerDetailsInput);
type Start = Pick<
  Extract<UpdateTimerInput, { action: "start" }>,
  "projectId" | "taskId" | "description"
>;
type TimePage = {
  managed?: () => void;
  checkAccess: (signal: AbortSignal) => Promise<void>;
  updated: (before: TimerSnapshot, after: TimerSnapshot, change?: Change) => void;
};
type Options = {
  workspaceId: string;
  initial: TimerSnapshot;
  canBill: boolean;
  team: boolean;
  time?: TimePage;
  overview?: {
    checkAccess: TimePage["checkAccess"];
    refresh: () => void;
    refreshWorking: () => void;
  };
};

export function hasSavedWork(before: TimerSnapshot, after: TimerSnapshot, firstStopMs?: number) {
  // A replay can return a much later sample. Exclude the wait for the retry.
  return firstStopMs === undefined
    ? timerElapsedSeconds({ ...before, serverNow: after.serverNow }, 0) > 0
    : timerElapsedSeconds(before, firstStopMs) > 0;
}

export function sameDetails(a: TimerSnapshot, b: TimerSnapshot) {
  return a.task?.id === b.task?.id && a.description === b.description;
}

const unknown = "The server did not confirm the change. Retry to check the result.";
export function useTimer({ workspaceId, initial, canBill, team, time, overview }: Options) {
  const router = useRouter();
  const entry = useContext(ProjectArchive);
  const deny = useContext(AccessDenied);
  const busy = useRef(false);
  const restorePending = useRef(false);
  const background = useRef<AbortController | null>(null);
  const [local, setLocal] = useState<TimerSnapshot | TeamState>();
  const [pending, setPending] = useState(false);
  const sampleTime = useRef<number | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<{
    firstStopMs?: number;
    input: Change;
    before: TimerSnapshot | TeamState;
  }>();
  const retry = unconfirmed?.input;
  const [stopped, setStopped] = useState<{ projectId: string; saved: boolean }>();
  const [needsReload, setNeedsReload] = useState(false);
  const [issue, setIssue] = useState<TimerIssue | null>(null);
  const [billableRevision, setBillableRevision] = useState<number>();
  const snapshot = !time?.managed && local && local.revision >= initial.revision ? local : initial;
  const billable = canBill && billableRevision === snapshot.revision;
  const apiPath = `/api/v1/workspaces/${workspaceId}/timer`;

  async function accessLost(response: Response) {
    if ((time || overview) && (await workspaceDenied(response.clone()))) {
      deny?.(response.status === 401 ? "You are signed out. Sign in again." : "Checking access…");
      return true;
    }
    if (response.status === 401) {
      router.replace("/sign-in");
      return true;
    }
    return false;
  }

  async function read(signal: AbortSignal) {
    const response = await apiFetch(apiPath, {
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (!response.ok) {
      await accessLost(response);
      throw new Error("Timer read failed.");
    }
    return readSnapshot(await response.json(), team && !time, !!time);
  }

  function publish(
    updated: TimerSnapshot | TeamState,
    input?: Change,
    before: TimerSnapshot | TeamState = snapshot,
  ) {
    if (input?.action === "start") entry?.clear();
    sampleTime.current = performance.now();
    setLocal(updated);
    setNeedsReload(false);
    const sameTimer =
      input &&
      updated.projectId === snapshot.projectId &&
      ((input.action === "details" && updated.revision === input.revision) ||
        ((input.action === "pause" || input.action === "resume") &&
          updated.revision === input.revision + 1));
    if (!time || input || snapshot.revision !== updated.revision)
      setBillableRevision(sameTimer && billable ? updated.revision : undefined);
    if (time && hasElapsed(before) && hasElapsed(updated)) time.updated(before, updated, input);
    else if (!input || input.action === "stop") {
      if (entry?.keepPage()) {
        if (
          input?.action === "stop" &&
          hasElapsed(before) &&
          hasElapsed(updated) &&
          before.projectId
        ) {
          setStopped({
            projectId: before.projectId,
            saved: hasSavedWork(before, updated, unconfirmed?.firstStopMs),
          });
        }
        return;
      }
      // Stop can finish after Back has already opened the project directory.
      if (!overview || location.pathname === `/app/workspaces/${workspaceId}/projects`)
        router.refresh();
      else overview.refresh();
    } else if (team) overview?.refreshWorking();
  }

  async function execute(input?: Change, automatic = false) {
    if (busy.current) {
      if (automatic) restorePending.current = true;
      return;
    }
    const deferred = automatic && restorePending.current;
    if (automatic) restorePending.current = false;
    // An automatic read must not disable the focused control or drop a user action.
    background.current?.abort();
    const controller = new AbortController();
    background.current = automatic ? controller : null;
    busy.current = !automatic;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    if (!automatic) {
      setStopped(undefined);
      setPending(true);
      setIssue(null);
    }
    let firstStopMs: number | undefined;
    let sent = false;
    let before = unconfirmed?.before ?? snapshot;
    try {
      await (time ?? overview)?.checkAccess(signal);
      if (!input) {
        const current = await read(signal);
        signal.throwIfAborted();
        publish(current);
        if (!automatic) setUnconfirmed(undefined);
        const changed =
          current.revision !== snapshot.revision ||
          (hasElapsed(current) && hasElapsed(snapshot) && !sameDetails(current, snapshot));
        if (!retry && (!deferred || changed)) setIssue(null);
        return;
      }
      // A replacement of the details does not increment the timer revision.

      if (time && (input.action === "details" || input.action === "stop") && hasElapsed(before)) {
        const current = await read(signal);
        if (!hasElapsed(current)) throw new Error("Missing timer sample.");
        const matchesRetry =
          retry &&
          input.action === "details" &&
          (current.task?.id ?? null) === input.taskId &&
          current.description === (input.description?.trim() || null);
        // A later revision can be the result of the original Stop. Replay its key.
        const moved = current.revision !== input.revision;
        const stopRetry = retry && input.action === "stop";
        if (moved ? !stopRetry : !matchesRetry && !sameDetails(current, before)) {
          publish(current);
          setUnconfirmed(undefined);
          setIssue({
            kind: "conflict",
            message: stopRetry
              ? "The timer is still active. The details changed. Check them before you stop."
              : (retry ? "The first result is unknown. " : "") +
                conflictMessages.get("timer_stale")!,
          });
          return;
        }
        // Keep the server sample taken before Stop. A replay can arrive much later.
        if (input.action === "stop" && !moved) before = current;
      }
      const details = input.action === "details";
      const body = details
        ? { revision: input.revision, taskId: input.taskId, description: input.description }
        : input;
      if (entry && input.action === "stop")
        firstStopMs = sampleTime.current === null ? 0 : performance.now() - sampleTime.current;
      sent = true;
      const response = await apiFetch(apiPath + (details ? "/details" : ""), {
        method: details ? "PUT" : "PATCH",
        credentials: "same-origin",
        signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (response.ok) {
        const updated = readSnapshot(await response.json(), team && !time, !!time);
        setUnconfirmed(undefined);
        publish(updated, input, before);
        return;
      }
      if (await accessLost(response)) return;
      if (![400, 403, 404, 409].includes(response.status))
        throw new Error("Timer change was not confirmed.");
      const code = await readIssueCode(response);
      const message =
        conflictMessages.get(code ?? "") ??
        (response.status === 409
          ? "Check the current timer state and try again."
          : time && response.status === 400
            ? `Use one line of up to ${WORK_DESCRIPTION_LIMIT} characters without tabs or other control characters.`
            : time && response.status === 404
              ? "The project or task is unavailable. Check your selection."
              : "You cannot make this change. Reload the timer.");
      setUnconfirmed(undefined);
      setNeedsReload(true);
      const archived = code === "timer_project_archived";
      if (archived && entry) entry.refuse();
      else {
        // A refusal of a retry cannot tell us whether the original write succeeded.
        setIssue({
          kind: "conflict",
          message:
            retry && time
              ? "The first result is unknown. Check the current timer. " + message
              : message,
        });
      }
      if (response.status === 409 || time) {
        try {
          publish(await read(signal));
          if (time && (archived || response.status === 404)) (time.managed ?? router.refresh)();
        } catch {
          // Keep the reason and require a successful read before another change.
        }
      }
    } catch {
      if (controller.signal.aborted || deferred) return;
      if (input && sent) {
        setUnconfirmed(unconfirmed ?? { input, before, firstStopMs });
        setIssue({ kind: "unknown", message: unknown });
      } else {
        if (time) setNeedsReload(true);
        setIssue({
          kind: retry ? "unknown" : "conflict",
          message: "Could not read the timer. Reload to try again.",
        });
      }
    } finally {
      if (!automatic) {
        busy.current = false;
        setPending(false);
      }
    }
  }

  const account = useRef<Promise<Response> | undefined>(undefined);
  const restore = useEffectEvent(() => {
    void withReturnCheck(account.current, () => execute(undefined, true));
    account.current = undefined;
  });
  // Wait for the action result to render before comparing the next sample.
  useEffect(() => {
    if (!pending && restorePending.current) restore();
  }, [pending]);
  const watch = !!time && !time.managed;
  useEffect(() => {
    if (!watch) return;
    // Focus and visibility can both change when the user returns to the tab.
    let frame = 0;
    function visible() {
      cancelAnimationFrame(frame);
      if (document.visibilityState !== "visible") return;
      account.current = returnCheck();
      if (busy.current) restorePending.current = true;
      else frame = requestAnimationFrame(() => restore());
    }
    function restored(event: PageTransitionEvent) {
      if (event.persisted) visible();
    }
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    window.addEventListener("pageshow", restored);
    return () => {
      cancelAnimationFrame(frame);
      background.current?.abort();
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", visible);
      window.removeEventListener("pageshow", restored);
    };
  }, [watch]);

  function change(action: UpdateTimerInput["action"], start?: Start) {
    const base = { revision: snapshot.revision, requestKey: crypto.randomUUID() };
    if (action === "start" && start) void execute({ ...base, action, ...start });
    if (action === "stop") void execute({ ...base, action, ...(canBill ? { billable } : {}) });
    if (action === "pause" || action === "resume") void execute({ ...base, action });
  }
  return {
    snapshot,
    stopped,
    reloadAfterArchive: !!entry?.status && entry.status !== "restored" && !issue && !retry,
    pending,
    issue,
    retry,
    execute,
    change,
    disabled: pending || needsReload,
    billable,
    dismiss: () => {
      if (!needsReload && !retry) setIssue(null);
    },
    setBillable: (checked: boolean) => setBillableRevision(checked ? snapshot.revision : undefined),
  };
}
