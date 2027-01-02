"use client";
import type { ProjectItem, TimerSnapshot, WorkspaceRole } from "@devws/contracts";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ProjectMark } from "@/components/ui/project-mark";
import { useWorkAccess } from "./work-access";
export { matchesTimerAccess } from "./work-access";
import { useHydrated } from "../use-hydrated";
import { BillableCheckbox } from "../time-entries/billable-checkbox";
import { Dialog } from "@/components/ui/dialog";
import { shortDuration, overviewTime } from "@/lib/display";
import { timerElapsedSeconds } from "../time-entries/duration";
import { useElapsed } from "../time-entries/use-elapsed";
import { hasElapsed, sameDetails, useTimer } from "../time-entries/use-timer";
import { confirmDiscard, useLeaveWarning } from "./use-leave-warning";
import { TimerTask, WorkDescription, type DescriptionField } from "./timer-task";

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

function everySecond(update: () => void) {
  const interval = window.setInterval(update, 1000);
  return () => window.clearInterval(interval);
}

function RunningDigits({
  snapshot,
  readClock,
}: {
  snapshot: TimerSnapshot;
  readClock: () => number;
}) {
  const seconds = useSyncExternalStore(everySecond, () =>
    timerElapsedSeconds(snapshot, readClock() - Date.parse(snapshot.serverNow)),
  );
  return shortDuration(seconds, "timer");
}

function LocalDigits({ snapshot }: { snapshot: TimerSnapshot }) {
  return shortDuration(useElapsed(snapshot), "timer");
}

export function stoppedWithoutWork(before: TimerSnapshot, after: TimerSnapshot) {
  return (
    before.state !== "idle" &&
    before.revision + 1 === after.revision &&
    !before.recordedSeconds &&
    (!before.runningSince || Date.parse(after.serverNow) - Date.parse(before.runningSince) < 1000)
  );
}

const iconButton =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground";
const changedElsewhere = "The timer changed elsewhere. Check the current timer.";
export function TimeTimer({
  workspaceId,
  userId,
  role,
  owner,
  team,
  projects,
  initial,
  refresh,
  home,
}: TimerProps & {
  refresh?: () => void;
  home?: {
    readClock: () => number;
    publish: (value: TimerSnapshot) => void;
    setUnconfirmed: (value: boolean) => void;
    recordSession: (id: string) => void;
    rate: string;
    rateLabel?: string;
    more?: () => void;
    zone: string;
    failed: boolean;
    reload: () => void;
    unknown: boolean;
    loading: boolean;
  };
}) {
  const router = useRouter();
  const ready = useHydrated();
  const checkAccess = useWorkAccess({ workspaceId, userId, role, owner });
  const [draft, setDraft] = useState<Draft>();
  const [open, show] = useState<
    false | { edited: boolean; dirty: boolean; feedbackHeight: number }
  >(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [notice, setNotice] = useState("");
  const [last, remember] = useState(initial);
  const ownRevision = useRef<number | undefined>(undefined);
  const region = useRef<HTMLElement>(null);
  const reload = useRef<HTMLButtonElement>(null);
  const target = useRef<"edit" | "description" | null>(null);
  const message = useRef<HTMLParagraphElement>(null);
  const focus = useRef(false);
  const edit = useRef<HTMLButtonElement>(null);
  const description = useRef<DescriptionField>(null);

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
      managed: home?.reload,
      updated(before, after, input) {
        if (home) {
          // Only a continuous chain of confirmed changes proves the web start.
          if (input && input.action !== "details") {
            const ours = input.action === "start" || ownRevision.current === input.revision;
            const next = after.revision === input.revision + 1;
            if (
              ours &&
              next &&
              input.action === "stop" &&
              after.state === "idle" &&
              before.projectId &&
              (before.recordedSeconds > 0 ||
                (before.runningSince &&
                  Date.parse(before.serverNow) - Date.parse(before.runningSince) >= 1000))
            ) {
              home.recordSession(before.projectId);
            }
            ownRevision.current =
              ours && next && after.state !== "idle" ? after.revision : undefined;
          }
          remember(after);
          home.publish(after);
        }
        const changed = before.revision !== after.revision || !sameDetails(before, after);
        const refreshWork =
          input?.action === "stop" || (!input && before.revision !== after.revision);
        if (refreshWork && !home) refresh?.();
        if (
          !home &&
          ((refreshWork && !refresh) || (after.state !== "idle" && !currentProject(after)))
        )
          router.refresh();
        if (!input) {
          if (changed) {
            if (
              (before.state === "idle") !== (after.state === "idle") &&
              region.current?.contains(document.activeElement) &&
              document.activeElement !== reload.current
            )
              focus.current = true;
            setNotice(changedElsewhere);
          } else if (focus.current) setNotice("Timer reloaded.");
          return;
        }
        if (input.action === "stop") {
          const empty = stoppedWithoutWork(before, after);
          setDraft(undefined);
          setNotice(
            empty
              ? "Timer stopped. No whole seconds of work. Nothing was saved."
              : home
                ? "Timer stopped."
                : refresh
                  ? "Timer stopped. Work outside the selected period or filters is not shown."
                  : "Timer stopped. Work outside the selected week is not shown.",
          );
        } else if (input.action === "start" || input.action === "details") {
          show(false);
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
              ? changedElsewhere
              : input.action === "pause"
                ? "Timer paused."
                : "Timer resumed.",
          );
        }
      },
    },
  });
  const { pending, issue, retry, change, execute } = timer;
  if (home && !pending && (last.revision !== initial.revision || !sameDetails(last, initial))) {
    remember(initial);
    setNotice(changedElsewhere);
  }
  const snapshot = hasElapsed(timer.snapshot) ? timer.snapshot : initial;
  const active = snapshot.state !== "idle";
  const running = snapshot.state === "running";
  const values = draft ?? fields(snapshot);
  const selected = projects.find((p) => p.id === values.projectId);
  const editing = !!draft && values.base.state !== "idle";
  const choosingProject = !active || !editing;
  const taskProject =
    active && snapshot.projectId === values.projectId ? snapshot.projectId : (selected?.id ?? "");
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
  const uncertain = timer.disabled || !!retry;
  const setUnconfirmed = home?.setUnconfirmed;
  useLayoutEffect(() => {
    setUnconfirmed?.(uncertain);
  }, [setUnconfirmed, uncertain]);
  const locked = !ready || uncertain;
  const feedback = issue?.message || notice;
  useLeaveWarning(edited);
  const modal = !!open && !home?.failed;
  useLayoutEffect(() => {
    if (modal && !dialog.current?.open) dialog.current?.showModal();
    if (!modal) dialog.current?.close();
    if (target.current) {
      const field = target.current === "edit" ? edit.current : description.current;
      (field ?? reload.current)?.focus();
      target.current = null;
    }
    if (!pending && focus.current && feedback) {
      focus.current = false;
      message.current?.focus();
    }
  }, [pending, feedback, draft, snapshot, modal]);
  function closeDialog() {
    if (pending || retry) return;
    if (!edited) setDraft(undefined);
    show(false);
  }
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
  function saveDetails() {
    if (!description.current?.validate()) return;
    const details = {
      taskId: values.task?.id ?? null,
      description: values.description.trim() || null,
    };
    if (active)
      act(() => void execute({ action: "details", revision: snapshot.revision, ...details }));
    else act(() => change("start", { projectId: values.projectId, ...details }));
  }
  const form = (
    <fieldset
      disabled={!ready || pending || !!retry || detached}
      className="flex min-w-0 flex-1 flex-wrap items-start gap-3"
    >
      {choosingProject && (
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
          {selected && <ProjectMark {...selected} clamp={!!home} />}
        </label>
      )}
      <div className="min-w-0 flex-1 basis-40">
        <TimerTask
          key={taskProject}
          projectId={taskProject}
          task={values.task}
          workspaceId={workspaceId}
          checkAccess={checkAccess}
          choose={(task) => update({ task })}
        />
      </div>
      <WorkDescription
        ref={description}
        value={values.description}
        change={(description) => update({ description })}
        hint={team ? "The Team Owner can read this after you stop the timer." : undefined}
      />
    </fieldset>
  );
  const feedbackPanel = (
    <>
      {feedback && (
        <p role={issue ? "alert" : "status"} tabIndex={-1} ref={message}>
          {feedback}
        </p>
      )}
      {retry && (
        <Button className="w-fit" disabled={pending} onClick={() => act(() => void execute(retry))}>
          Retry timer change
        </Button>
      )}
    </>
  );
  const draftControls = (
    <>
      {stale && !(home && pending) && (
        <p>
          Your entries are still here. The timer changed. Check the current details before you
          continue.
        </p>
      )}
      {(home || ((active || detached) && draft)) && (
        <div className={home ? "contents" : "flex flex-wrap items-center gap-2"}>
          {active && (
            <Button disabled={locked || detached || !dirty} onClick={saveDetails}>
              Save details
            </Button>
          )}
          <Button
            variant="outline"
            disabled={pending || !!retry}
            onClick={() => {
              if (home && edited && !confirmDiscard("Discard your timer details?")) return;
              show(false);
              target.current = "edit";
              timer.dismiss();
              setDraft(undefined);
              setNotice("");
            }}
          >
            Cancel
          </Button>
          {active && dirty && (
            <p className="basis-full" id="timer-unsaved">
              Save or cancel your details first.
            </p>
          )}
        </div>
      )}
    </>
  );
  const toggle = (inside = false) =>
    active && (
      <Button
        variant={inside ? "outline" : "default"}
        className={inside ? "mr-auto bg-muted" : home ? "min-h-10 flex-1 text-xs" : undefined}
        disabled={locked}
        onClick={() => act(() => change(snapshot.state === "running" ? "pause" : "resume"))}
      >
        {home && (
          <Icon
            name={snapshot.state === "running" ? "pause" : "play"}
            className="size-4 fill-current"
          />
        )}
        {snapshot.state === "running" ? "Pause" : "Resume"}
      </Button>
    );
  const stop = (
    <Button
      variant="outline"
      className={home ? "min-h-10 flex-1 border-border bg-muted text-xs" : undefined}
      aria-describedby={dirty ? "timer-unsaved" : undefined}
      disabled={locked || dirty}
      onClick={() => act(() => change("stop"))}
    >
      {home && <Icon name="stop" className="size-4 fill-current text-destructive" />}
      Stop
    </Button>
  );
  const bill = owner && (
    <BillableCheckbox checked={timer.billable} disabled={locked} onChange={timer.setBillable} />
  );
  const clock = (
    <div>
      <p
        role="timer"
        aria-label="Elapsed work"
        className="font-mono text-2xl font-semibold tabular-nums"
      >
        {home ? (
          running ? (
            <RunningDigits snapshot={snapshot} readClock={home.readClock} />
          ) : (
            shortDuration(snapshot.recordedSeconds, "timer")
          )
        ) : (
          <LocalDigits key={snapshot.serverNow + snapshot.revision} snapshot={snapshot} />
        )}
      </p>
      <p className="text-xs text-muted-foreground">Pauses excluded</p>
    </div>
  );
  const start = (
    <Button disabled={locked || !selected || detached} onClick={saveDetails}>
      Start timer
    </Button>
  );
  const reloadTimer = () => act(() => void execute());
  const reloadButton = (inside = false) => (
    <button
      type="button"
      ref={inside ? undefined : reload}
      aria-label="Reload timer"
      title={home ? "Reload timer" : undefined}
      className={home ? iconButton : "w-fit text-muted-foreground underline underline-offset-4"}
      disabled={!ready || pending}
      onClick={reloadTimer}
    >
      {home ? <Icon name="refresh" className="size-4" /> : "Reload timer"}
    </button>
  );
  function editDetails() {
    target.current = "description";
    timer.dismiss();
    setDraft(fields(snapshot));
    setNotice("");
  }
  const mark = active && (
    <ProjectMark
      clamp={!!home}
      id={snapshot.projectId}
      name={currentProject(snapshot)?.name ?? snapshot.projectName}
      color={snapshot.projectColor}
      icon={snapshot.projectIcon}
    />
  );
  if (home) {
    const cardDraft = modal ? open.edited : edited;
    const canStart = !!projects.length || cardDraft;
    return (
      <section
        ref={region}
        aria-label="Your timer"
        data-timer=""
        id="project-timer"
        className="min-w-0 text-xs wrap-anywhere"
      >
        <div
          inert={modal}
          aria-hidden={modal}
          className="flex min-h-[15.75rem] flex-col justify-between gap-1 px-[1.125rem] py-4"
        >
          <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-2">
            {active ? (
              <strong
                className={
                  "flex items-center gap-2 font-semibold " +
                  (running ? "text-success" : "text-warning")
                }
              >
                <span className="mx-1 size-2 rounded-full bg-current ring-4 ring-current/10" />
                {running ? "Active session" : "Paused session"}
              </strong>
            ) : (
              <strong className="text-sm">Ready to track</strong>
            )}
            <div className="flex h-4 items-center justify-self-end">{reloadButton()}</div>
            {active && (
              <>
                <a
                  className="col-span-2 min-w-0 text-sm font-semibold hover:underline [&_[title]]:line-clamp-1"
                  href={`/app/workspaces/${workspaceId}/projects/${snapshot.projectId}/time-entries`}
                >
                  {mark}
                </a>
                <div className="col-span-2 -mt-1 flex h-4 items-center justify-between gap-1">
                  <span
                    className="truncate"
                    title={[snapshot.task?.title, snapshot.description].filter(Boolean).join(" · ")}
                  >
                    {snapshot.task?.title || snapshot.description || "No description"}
                  </span>
                  <button
                    ref={edit}
                    type="button"
                    className={
                      cardDraft
                        ? "min-h-6 shrink-0 text-muted-foreground hover:underline"
                        : iconButton
                    }
                    aria-label={cardDraft ? "Continue draft" : "Edit details"}
                    title={cardDraft ? undefined : "Edit details"}
                    disabled={pending || (locked && !draft)}
                    onClick={() => {
                      if (!edited) editDetails();
                      show({ edited, dirty, feedbackHeight: message.current?.offsetHeight ?? 0 });
                    }}
                  >
                    {cardDraft ? "Continue draft" : <Icon name="pencil" className="size-4" />}
                  </button>
                </div>
              </>
            )}
          </div>
          {active ? (
            <>
              <div className="[&_[role=timer]]:text-[clamp(2.5rem,2.65vw,3.375rem)] [&_[role=timer]]:leading-[1.12] [&_[role=timer]]:font-medium [&_[role=timer]]:tracking-[-0.065em] [&_[role=timer]+p]:sr-only">
                {clock}
                <div className="mt-1 flex flex-wrap items-center gap-x-2 text-[0.6875rem] text-muted-foreground [&_input]:size-3.5 [&_label]:gap-1 [&_label]:text-[0.6875rem]">
                  {running && (
                    <span>Running since {overviewTime(snapshot.runningSince, home.zone)}</span>
                  )}
                  {bill}
                  <span title={"Saved rate · " + home.rate}>
                    <span className="sr-only">Saved rate · {home.rate}</span>
                    <span aria-hidden="true">{home.rateLabel ?? home.rate}</span>
                  </span>
                </div>
              </div>
              <div className="flex gap-2.5 pt-1.5">
                {toggle()}
                {stop}
              </div>
            </>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">
                {cardDraft ? "Unsent timer details" : "No active session"}
              </p>
              {home.loading && !draft ? (
                <p>Loading projects…</p>
              ) : canStart ? (
                <Button
                  className="min-h-10 text-xs"
                  ref={edit}
                  disabled={pending || (locked && !draft)}
                  onClick={() =>
                    show({ edited, dirty, feedbackHeight: message.current?.offsetHeight ?? 0 })
                  }
                >
                  <Icon name="play" className="size-4 fill-current" />
                  {cardDraft ? "Continue draft" : "Start session"}
                </Button>
              ) : (
                <p>
                  {home.unknown
                    ? "Available projects · Unknown"
                    : "Select New project to create a project."}
                </p>
              )}
            </>
          )}
          {(modal ? open.dirty : dirty) && active && (
            <p id={modal ? undefined : "timer-unsaved"}>Save or cancel your details first.</p>
          )}
          {modal
            ? open.feedbackHeight > 0 && <div style={{ height: open.feedbackHeight }} />
            : feedbackPanel}
        </div>
        <Dialog
          ref={dialog}
          aria-label={active ? "Edit details" : "Start session"}
          onCancel={(event) => {
            event.preventDefault();
            closeDialog();
          }}
        >
          {modal && (
            <div className="relative grid grid-cols-1 gap-4 text-sm">
              <h2 className="pr-9 font-semibold">{active ? "Edit details" : "Start session"}</h2>
              {active && (
                <div>
                  {mark}
                  <p className="text-xs text-muted-foreground">Saved rate · {home.rate}</p>
                </div>
              )}
              {form}
              {home.more && choosingProject && (
                <button className="w-fit underline" onClick={home.more}>
                  Load more timer projects
                </button>
              )}
              {active && stale && (
                <p>
                  Current timer · {snapshot.task?.title ?? "No task"} ·{" "}
                  {snapshot.description ?? "No description"}
                </p>
              )}
              <div className="flex flex-wrap items-start justify-end gap-2">
                {active ? toggle(true) : start}
                {draftControls}
              </div>
              <div className="flex flex-wrap items-center gap-2 empty:hidden [&>p]:min-w-0 [&>p]:flex-1">
                {(issue || stale || notice === changedElsewhere) && reloadButton(true)}
                {feedbackPanel}
              </div>
              <button
                type="button"
                className={iconButton + " absolute -top-1 right-0"}
                aria-label="Close"
                title="Close and keep draft"
                disabled={pending || !!retry}
                onClick={closeDialog}
              >
                <Icon name="close" />
              </button>
            </div>
          )}
        </Dialog>
      </section>
    );
  }
  return (
    <section
      ref={region}
      aria-label="Your timer"
      data-timer=""
      className="grid min-w-0 gap-3 rounded-xl border bg-card p-4 text-sm wrap-anywhere"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-4">
        <div className="grid gap-1">
          <strong className="flex items-center gap-2">
            <Icon name="time" />
            {!active ? "No timer" : snapshot.state === "running" ? "Working" : "Paused"}
          </strong>
          {reloadButton()}
        </div>
        {active ? (
          <>
            <div className="min-w-0 flex-1 basis-40 font-medium">{mark}</div>
            <div className="grid min-w-0 flex-1 basis-48 gap-1">
              <strong>{snapshot.task?.title ?? "No task"}</strong>
              <p className="text-muted-foreground">{snapshot.description ?? "No description"}</p>
              <button
                type="button"
                ref={edit}
                className="w-fit underline underline-offset-4"
                disabled={locked || !!draft}
                onClick={editDetails}
              >
                Edit details
              </button>
            </div>
            {clock}
            <div className="flex flex-wrap items-center gap-2">
              {toggle()}
              {stop}
              {bill}
            </div>
          </>
        ) : projects.length || draft ? (
          <>
            {form}
            {start}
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
      {draftControls}
      {feedbackPanel}
    </section>
  );
}
