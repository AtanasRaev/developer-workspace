"use client";
import type { ProjectItem, TimerSnapshot, WorkspaceDetail, WorkspaceRole } from "@devws/contracts";
import { useRouter } from "next/navigation";
import { useContext, useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { ProjectMark } from "@/components/ui/project-mark";
import { directoryReader } from "../directory-read";
import { AccessDenied } from "../workspace-access";
import { useHydrated } from "../use-hydrated";
import { BillableCheckbox } from "../time-entries/billable-checkbox";
import { useElapsed } from "../time-entries/use-elapsed";
import { hasElapsed, sameDetails, useTimer } from "../time-entries/use-timer";
import { TimerTask } from "./timer-task";

export type TimerProps = {
  workspaceId: string;
  userId: string;
  owner: boolean;
  role: WorkspaceRole;
  team: boolean;
  projects: (Pick<ProjectItem, "id" | "name" | "color" | "icon"> & { projectName: string })[];
  initial: TimerSnapshot;
};
type Draft = {
  projectId: string;
  task: NonNullable<TimerSnapshot["task"]> | null;
  description: string;
  base: TimerSnapshot;
};
function fields(base: TimerSnapshot): Draft {
  return {
    projectId: base.projectId ?? "",
    task: base.task ?? null,
    description: base.description ?? "",
    base,
  };
}

function Clock({ snapshot }: { snapshot: TimerSnapshot }) {
  const seconds = useElapsed(snapshot);
  const parts = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  return (
    <div>
      <p
        role="timer"
        aria-label="Elapsed work"
        className="font-mono text-2xl font-semibold tabular-nums"
      >
        {parts.map((n) => String(n).padStart(2, "0")).join(":")}
      </p>
      <p className="text-xs text-muted-foreground">Pauses excluded</p>
    </div>
  );
}

export function stoppedWithoutWork(before: TimerSnapshot, after: TimerSnapshot) {
  return (
    before.state !== "idle" &&
    before.revision + 1 === after.revision &&
    !before.recordedSeconds &&
    (!before.runningSince || Date.parse(after.serverNow) - Date.parse(before.runningSince) < 1000)
  );
}

export function matchesTimerAccess(
  page: Pick<TimerProps, "userId" | "role" | "owner">,
  userId: string,
  workspace: Pick<WorkspaceDetail, "role" | "ownerId">,
) {
  return (
    page.userId === userId &&
    page.role === workspace.role &&
    (!page.owner || workspace.ownerId === userId)
  );
}

export function TimeTimer({
  workspaceId,
  userId,
  role,
  owner,
  team,
  projects,
  initial,
  refresh,
}: TimerProps & { refresh?: () => void }) {
  const router = useRouter();
  const ready = useHydrated();
  const deny = useContext(AccessDenied);
  const [draft, setDraft] = useState<Draft>();
  const [notice, setNotice] = useState("");
  const region = useRef<HTMLElement>(null);
  const reload = useRef<HTMLButtonElement>(null);
  const target = useRef<"edit" | "description" | null>(null);
  const message = useRef<HTMLParagraphElement>(null);
  const focus = useRef(false);
  const edit = useRef<HTMLButtonElement>(null);
  const description = useRef<HTMLInputElement>(null);

  async function checkAccess(signal: AbortSignal) {
    const read = directoryReader(signal, deny);
    const [me, workspace] = await Promise.all([
      read("/api/v1/me").then((response) => response.json()),
      read("/api/v1/workspaces/" + workspaceId).then((response) => response.json()),
    ]);
    signal.throwIfAborted();
    if (!matchesTimerAccess({ userId, role, owner }, me.data.user.id, workspace.data)) {
      deny?.("Checking access…");
      throw new Error("Workspace access changed.");
    }
  }

  function currentProject(snapshot: TimerSnapshot) {
    return projects.find(
      (project) =>
        project.id === snapshot.projectId && project.projectName === snapshot.projectName,
    );
  }

  const timer = useTimer({
    workspaceId,
    initial,
    canBill: owner,
    team,
    time: {
      checkAccess,
      updated(before, after, input) {
        const changed = before.revision !== after.revision || !sameDetails(before, after);
        const refreshWork =
          input?.action === "stop" || (!input && before.revision !== after.revision);
        if (refreshWork) refresh?.();
        if ((refreshWork && !refresh) || (after.state !== "idle" && !currentProject(after)))
          router.refresh();
        if (!input) {
          if (changed) {
            if (
              (before.state === "idle") !== (after.state === "idle") &&
              region.current?.contains(document.activeElement) &&
              document.activeElement !== reload.current
            )
              focus.current = true;
            setNotice("The timer changed elsewhere. Check the current timer.");
          } else if (focus.current) setNotice("Timer reloaded.");
          return;
        }
        if (input.action === "stop") {
          const empty = stoppedWithoutWork(before, after);
          setDraft(undefined);
          setNotice(
            empty
              ? "Timer stopped. No whole seconds of work. Nothing was saved."
              : refresh
                ? "Timer stopped. Work outside the selected period or filters is not shown."
                : "Timer stopped. Work outside the selected week is not shown.",
          );
        } else if (input.action === "start" || input.action === "details") {
          setDraft(undefined);
          const expected = input.action === "start" ? input.revision + 1 : input.revision;
          setNotice(
            after.revision !== expected ||
              (after.description ?? null) !== (input.description?.trim() || null) ||
              (after.task?.id ?? null) !== (input.taskId ?? null)
              ? "The timer changed again. Check the current timer."
              : input.action === "start"
                ? "Timer started."
                : "Details saved.",
          );
        } else {
          const same =
            after.revision === input.revision + 1 && before.projectId === after.projectId;
          if (same)
            setDraft(
              (current) =>
                current && { ...current, base: { ...current.base, revision: after.revision } },
            );
          setNotice(
            !same || !sameDetails(before, after)
              ? "The timer changed elsewhere. Check the current timer."
              : input.action === "pause"
                ? "Timer paused."
                : "Timer resumed.",
          );
        }
      },
    },
  });
  const { pending, issue, retry, change, execute } = timer;
  const snapshot = hasElapsed(timer.snapshot) ? timer.snapshot : initial;
  const active = snapshot.state !== "idle";
  const values = draft ?? fields(snapshot);
  const selected = projects.find((p) => p.id === values.projectId);
  const editing = !!draft && values.base.state !== "idle";
  const detached =
    !!draft && (editing !== active || (active && values.projectId !== snapshot.projectId));
  function differsFrom(base: TimerSnapshot) {
    return (
      values.projectId !== (base.projectId ?? "") ||
      values.task?.id !== base.task?.id ||
      values.description !== (base.description ?? "")
    );
  }
  const dirty = !!draft && (detached || differsFrom(snapshot));
  const edited = !!draft && differsFrom(draft.base);
  const stale =
    draft &&
    (detached ||
      (editing &&
        (draft.base.revision !== snapshot.revision || !sameDetails(draft.base, snapshot))));
  const locked = !ready || timer.disabled || !!retry;
  const feedback = issue?.message || notice;
  useLayoutEffect(() => {
    if (!edited) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [edited]);
  useLayoutEffect(() => {
    if (target.current) {
      const field = target.current === "edit" ? edit.current : description.current;
      (field ?? reload.current)?.focus();
      target.current = null;
    }
    if (!pending && focus.current && feedback) {
      focus.current = false;
      message.current?.focus();
    }
  }, [pending, feedback, draft, snapshot]);
  function act(send: () => void) {
    focus.current = true;
    setNotice("");
    send();
  }
  function update(partial: Partial<Draft>) {
    timer.dismiss();
    setDraft({ ...values, ...partial });
    setNotice("");
  }
  const details = { taskId: values.task?.id ?? null, description: values.description || null };
  const form = (
    <fieldset
      disabled={!ready || pending || !!retry || detached}
      className="flex min-w-0 flex-1 flex-wrap items-start gap-3"
    >
      {(!active || !editing) && (
        <label className="grid min-w-0 flex-1 basis-44 gap-1">
          Timer project
          <select
            aria-label="Timer project"
            className="h-9 max-w-full min-w-0 rounded-lg border border-input bg-card px-2"
            value={selected?.id ?? ""}
            onChange={(event) => update({ projectId: event.target.value, task: null })}
          >
            <option value="">Select project</option>
            {projects.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          {selected && <ProjectMark {...selected} />}
        </label>
      )}
      <div className="min-w-0 flex-1 basis-40">
        <TimerTask
          key={selected?.id}
          projectId={selected?.id ?? ""}
          task={values.task}
          workspaceId={workspaceId}
          checkAccess={checkAccess}
          choose={(task) => update({ task })}
        />
      </div>
      <label className="grid min-w-0 flex-1 basis-56 gap-1">
        Description · Optional
        <Input
          aria-label="Description · Optional"
          ref={description}
          autoComplete="off"
          placeholder="What did you work on?"
          value={values.description}
          aria-describedby="timer-description"
          onChange={(event) => update({ description: event.target.value })}
        />
        <span id="timer-description" className="text-xs text-muted-foreground">
          One line, up to 200 characters.{" "}
          {team && <span>The Team Owner can read this after you stop the timer.</span>}
        </span>
      </label>
    </fieldset>
  );
  return (
    <section
      ref={region}
      aria-label="Your timer"
      className="grid min-w-0 gap-3 rounded-xl border bg-card p-4 text-sm wrap-anywhere"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-4">
        <div className="grid gap-1">
          <strong className="flex items-center gap-2">
            <Icon name="time" />
            {!active ? "No timer" : snapshot.state === "running" ? "Working" : "Paused"}
          </strong>
          <button
            type="button"
            ref={reload}
            className="w-fit text-muted-foreground underline underline-offset-4"
            disabled={!ready || pending}
            onClick={() => act(() => void execute())}
          >
            Reload timer
          </button>
        </div>
        {active ? (
          <>
            <div className="min-w-0 flex-1 basis-40 font-medium">
              <ProjectMark
                id={snapshot.projectId}
                name={currentProject(snapshot)?.name ?? snapshot.projectName}
                color={snapshot.projectColor}
                icon={snapshot.projectIcon}
              />
            </div>
            <div className="grid min-w-0 flex-1 basis-48 gap-1">
              <strong>{snapshot.task?.title ?? "No task"}</strong>
              <p className="text-muted-foreground">{snapshot.description ?? "No description"}</p>
              <button
                type="button"
                ref={edit}
                className="w-fit underline underline-offset-4"
                disabled={locked || !!draft}
                onClick={() => {
                  target.current = "description";
                  timer.dismiss();
                  setDraft(fields(snapshot));
                  setNotice("");
                }}
              >
                Edit details
              </button>
            </div>
            <Clock key={snapshot.serverNow + snapshot.revision} snapshot={snapshot} />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                className="transition-none"
                disabled={locked}
                onClick={() => act(() => change(snapshot.state === "running" ? "pause" : "resume"))}
              >
                {snapshot.state === "running" ? "Pause" : "Resume"}
              </Button>
              <Button
                variant="outline"
                aria-describedby={dirty ? "timer-unsaved" : undefined}
                disabled={locked || dirty}
                onClick={() => act(() => change("stop"))}
              >
                Stop
              </Button>
              {owner && (
                <BillableCheckbox
                  checked={timer.billable}
                  disabled={locked}
                  onChange={timer.setBillable}
                />
              )}
            </div>
          </>
        ) : projects.length || draft ? (
          <>
            {form}
            <Button
              className="transition-none"
              disabled={locked || !selected || detached}
              onClick={() =>
                act(() => change("start", { projectId: values.projectId, ...details }))
              }
            >
              Start timer
            </Button>
          </>
        ) : (
          <p>
            Open{" "}
            <a className="underline" href={`/app/workspaces/${workspaceId}/projects`}>
              Projects
            </a>{" "}
            to find or add an active project.
          </p>
        )}
      </div>
      {active && draft && form}
      {stale && (
        <p>
          Your entries are still here. The timer changed. Check the current details before you
          continue.
        </p>
      )}
      {(active || detached) && draft && (
        <div className="flex flex-wrap items-center gap-2">
          {active && (
            <Button
              className="transition-none"
              disabled={locked || detached || !dirty}
              onClick={() =>
                act(
                  () =>
                    void execute({ action: "details", revision: snapshot.revision, ...details }),
                )
              }
            >
              Save details
            </Button>
          )}
          <Button
            variant="outline"
            disabled={pending || !!retry}
            onClick={() => {
              target.current = "edit";
              timer.dismiss();
              setDraft(undefined);
              setNotice("");
            }}
          >
            Cancel
          </Button>
          {active && dirty && <p id="timer-unsaved">Save or cancel your details first.</p>}
        </div>
      )}
      {feedback && (
        <p role={issue ? "alert" : "status"} tabIndex={-1} ref={message}>
          {feedback}
        </p>
      )}
      {retry && (
        <Button
          className="w-fit transition-none"
          disabled={pending}
          onClick={() => act(() => void execute(retry))}
        >
          Retry timer change
        </Button>
      )}
    </section>
  );
}
