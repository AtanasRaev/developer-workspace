"use client";

import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { useHydrated } from "@/components/app/use-hydrated";
import { useRecovery } from "../use-recovery";
import { WORK_DESCRIPTION_LIMIT } from "@devws/contracts/work-description-values";
import type {
  CreateTimeEntryInput,
  UpdateTimeEntryInput,
  TimeEntryItem,
  TimerSnapshot,
} from "@devws/contracts";
import {
  PositiveTimeEntryInterval,
  TimeEntryId,
  TimeEntryRevision,
} from "@devws/contracts/time-entry-values";
import { AccessDenied } from "../workspace-access";
import { useWorkPage } from "../work-history/work-page-access";
import type { WorkAccess } from "../work-history/work-access";
import { TimerTask, WorkDescription, type DescriptionField } from "../work-history/timer-task";
import { ProjectArchive } from "./project-entry";
import { EntryProject, type ProjectChoice } from "./entry-project";
import { formatDuration } from "./duration";
import { type FormEvent, useRef, useState, useContext, useEffect, useLayoutEffect } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MutationFeedback, SAVE_NO_SCRIPT, useApiMutation } from "../resource-mutation";
import { BillableCheckbox } from "./billable-checkbox";
import { type LocalTimeFieldValue, resolveLocalTime, selectTimeInstant } from "./local-time";

type Field = "Start" | "End";
type Task = NonNullable<TimerSnapshot["task"]> | null;
interface EditableEntry {
  id: string;
  sessionId: string | null;
  task: Task;
  description: string | null;
  revision: number;
  start: LocalTimeFieldValue;
  end: LocalTimeFieldValue;
  billable: boolean | null;
}

const EMPTY_TIME: LocalTimeFieldValue = {
  value: "",
  selectedInstant: "",
  result: { kind: "invalid" },
};

function TimeField({
  label,
  state,
  invalid,
  onChangeText,
  onSelectInstant,
}: {
  label: Field;
  state: LocalTimeFieldValue;
  invalid: boolean;
  onChangeText: (value: string) => void;
  onSelectInstant: (instant: string) => void;
}) {
  const fieldId = `time-entry-${label.toLowerCase()}`;
  const { value, result, selectedInstant } = state;
  const needsOffset = result.kind === "valid" && result.choices.length > 1;
  const invalidOffset = invalid && needsOffset && !selectedInstant;
  const invalidTime = invalid && !invalidOffset;

  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={fieldId}>{label}</Label>
      <Input
        name={label.toLowerCase()}
        id={fieldId}
        value={value}
        onChange={(event) => onChangeText(event.target.value)}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        aria-describedby={invalidTime ? "time-entry-hint time-entry-error" : "time-entry-hint"}
        aria-invalid={invalidTime || undefined}
        required
      />
      {needsOffset ? (
        <>
          <Label htmlFor={`${fieldId}-offset`}>{label} UTC offset</Label>
          <select
            id={`${fieldId}-offset`}
            value={selectedInstant}
            onChange={(event) => onSelectInstant(event.target.value)}
            aria-describedby={
              invalidOffset ? `${fieldId}-offset-hint time-entry-error` : `${fieldId}-offset-hint`
            }
            aria-invalid={invalidOffset || undefined}
            className="h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring aria-invalid:border-destructive md:text-sm"
          >
            <option value="">Select an offset</option>
            {result.choices.map(({ instant, offset }) => (
              <option key={instant} value={instant}>
                UTC{offset}
              </option>
            ))}
          </select>
          <p id={`${fieldId}-offset-hint`} className="text-sm text-muted-foreground">
            This local time occurs twice. Select the offset for your entry.
          </p>
        </>
      ) : null}
    </div>
  );
}

function changed(time: LocalTimeFieldValue, initial = EMPTY_TIME) {
  return (
    time.value !== initial.value ||
    selectTimeInstant(time.result, time.selectedInstant) !==
      selectTimeInstant(initial.result, initial.selectedInstant)
  );
}

function confirmation(
  data: unknown,
  body: CreateTimeEntryInput | UpdateTimeEntryInput,
  entry?: EditableEntry,
) {
  const saved = data as Partial<TimeEntryItem> | null;
  const id = TimeEntryId.parse(saved?.id);
  const revision = TimeEntryRevision.parse(saved?.revision);
  const duration = saved?.durationSeconds;
  const taskId = body.taskId === undefined ? (entry?.task?.id ?? null) : body.taskId;
  const description =
    body.description === undefined ? (entry?.description ?? null) : body.description;
  const modified =
    entry &&
    (entry.start.selectedInstant !== body.startsAt ||
      entry.end.selectedInstant !== body.endsAt ||
      body.billable !== undefined ||
      body.taskId !== undefined ||
      body.description !== undefined);
  if (
    !saved ||
    !duration ||
    !Number.isSafeInteger(duration) ||
    duration < 1 ||
    (entry && id !== entry.id) ||
    revision !== (entry ? entry.revision + Number(modified) : 0) ||
    saved.startsAt !== body.startsAt ||
    saved.endsAt !== body.endsAt ||
    saved.billable !== (body.billable ?? entry?.billable) ||
    saved.taskId !== taskId ||
    saved.description !== description
  ) {
    throw new Error("Unexpected time entry response.");
  }
  return { id, duration };
}

const uncertain =
  "The request may already be saved, or the project changed. Check the project time entries before you add more time.";

export function TimeEntryForm({
  access,
  projects,
  initialProject,
  pagePath,
  timeZone,
  entry,
}: {
  access: WorkAccess;
  projects?: ProjectChoice[];
  initialProject: string;
  pagePath: string;
  timeZone: string;
  entry?: EditableEntry;
}) {
  const archive = useContext(ProjectArchive);
  const status = archive?.status;
  const archiveNotice = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    archiveNotice.current?.focus();
  }, [status]);
  const [retryOnly, setRetryOnly] = useState(false);
  const deny = useContext(AccessDenied);
  const { issue, setIssue, pending, blocked, submit } = useApiMutation((data) => data, {
    timeout: 30000,
    rejectedMessage: retryOnly ? uncertain : undefined,
    onUnauthorized: () => deny?.("You are signed out. Sign in again."),
    unknownMessage: entry
      ? "The server did not confirm the correction. Copy your text before you reload the time entry."
      : undefined,
  });
  const attempt = useRef<CreateTimeEntryInput | null>(null);
  const [projectId, setProject] = useState(initialProject);
  const [saved, setSaved] = useState({ projectId: initialProject, id: "" });
  const descriptionRef = useRef<DescriptionField>(null);
  const [task, setTask] = useState<Task>(entry?.task ?? null);
  const [description, setDescription] = useState(entry?.description ?? "");
  const [start, setStart] = useState(entry?.start ?? EMPTY_TIME);
  const [end, setEnd] = useState(entry?.end ?? EMPTY_TIME);
  const [billable, setBillable] = useState(entry ? entry.billable : false);
  const [invalidField, setInvalidField] = useState<Field>();
  const [notice, setNotice] = useState<{ href?: string; text: string }>();
  const message = useRef<HTMLParagraphElement>(null);
  const locked = blocked || issue?.kind === "rejected" || (!!entry && issue?.kind === "unknown");
  const recovery = useRecovery(locked);
  const disabled = !useHydrated() || pending || locked;
  const reloadLabel = entry
    ? "Reload time entry"
    : projects
      ? "Reload Add time"
      : "Reload time entries";
  const listPath =
    "/app/workspaces/" + access.workspaceId + "/projects/" + projectId + "/time-entries";
  const apiPath = listPath.replace("/app/", "/api/v1/") + (entry ? "/" + entry.id : "");
  const dirty =
    projectId !== saved.projectId ||
    changed(start, entry?.start) ||
    changed(end, entry?.end) ||
    task?.id !== entry?.task?.id ||
    description !== (entry?.description ?? "") ||
    billable !== (entry ? entry.billable : false);
  if (dirty && notice?.href) setNotice(undefined);
  const { reload, checkAccess, request: requestRef } = useWorkPage(access, dirty, !!status);
  useLayoutEffect(() => {
    if (notice) message.current?.focus();
  }, [notice]);

  useLayoutEffect(() => {
    if (!projects && notice?.href) changeDocument("assign", notice.href);
  }, [projects, notice]);

  function invalidate(field: Field, message: string) {
    setInvalidField(field);
    setIssue({ kind: "invalid", message });
  }

  function readTime(field: Field, { result, selectedInstant }: LocalTimeFieldValue) {
    const instant = selectTimeInstant(result, selectedInstant);
    if (instant) return instant;

    if (result.kind === "gap") {
      invalidate(field, `${field} does not exist in ${timeZone}. Enter another time.`);
    } else if (result.kind === "unsupported-zone") {
      invalidate(field, `This browser cannot use the configured time zone ${timeZone}.`);
    } else if (result.kind === "valid" && result.choices.length > 1 && !selectedInstant) {
      invalidate(field, `Select a UTC offset for ${field.toLowerCase()}.`);
    } else {
      invalidate(field, `Enter a valid ${field.toLowerCase()} date and time.`);
    }
  }

  function setField(field: Field, state: LocalTimeFieldValue) {
    if (field === "Start") setStart(state);
    else setEnd(state);

    if (issue?.kind === "invalid" && (invalidField === undefined || invalidField === field)) {
      setIssue(null);
      setInvalidField(undefined);
    }
  }

  function changeFieldText(field: Field, value: string) {
    setField(field, { value, selectedInstant: "", result: resolveLocalTime(value, timeZone) });
  }

  function describeIssue(status: 400 | 409, code: string | undefined) {
    if (archive && code === "project_archived") {
      archive.refuse();
      if (!retryOnly) return null;
    }
    if (retryOnly) return { kind: "conflict" as const, message: uncertain };
    if (code === "task_archived")
      return "This task is archived. Select another task or remove the task.";
    if (status === 409 && code === "overlap") {
      return "This interval overlaps another time entry. Change the start or end and try again.";
    }
    if (status === 409 && code === "timer_overlap") {
      return "This interval overlaps work in the unfinished timer. Change the start or end and try again.";
    }
    if (status === 400 && code === "future_timestamp") {
      setInvalidField("End");
      return "End cannot be in the future.";
    }
    if (status === 400)
      return `Check the times and enter a description of up to ${WORK_DESCRIPTION_LIMIT} characters on one line.`;
  }

  async function saveEntry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;

    setNotice(undefined);
    setInvalidField(undefined);
    if (!projectId) {
      setIssue({ kind: "invalid", message: "Select an active project." });
      return;
    }
    const startsAt = readTime("Start", start);
    if (!startsAt) return;
    const endsAt = readTime("End", end);
    if (!endsAt) return;
    if (!PositiveTimeEntryInterval.safeParse([startsAt, endsAt]).success) {
      invalidate("End", "End must be after start.");
      return;
    }

    if (!entry?.sessionId && !attempt.current && !descriptionRef.current?.validate()) {
      setIssue(null);
      return;
    }
    const text = description.trim() || null;
    const controller = new AbortController();
    requestRef.current = controller;
    let outcome;
    if (entry) {
      const body: UpdateTimeEntryInput = { startsAt, endsAt, revision: entry.revision };
      if (billable !== null && billable !== entry.billable) body.billable = billable;
      if (!entry.sessionId) {
        if (task?.id !== entry.task?.id) body.taskId = task?.id ?? null;
        if (text !== entry.description) body.description = text;
      }
      outcome = await submit(
        "PATCH",
        apiPath,
        body,
        "The time entry or project changed. Reload the time entry before you edit again.",
        (data) => {
          confirmation(data, body, entry);
          if (!dirty) setNotice({ text: "No changes to save." });
          else reload();
        },
        describeIssue,
        controller.signal,
      );
    } else {
      const body = (attempt.current ??= {
        creationKey: crypto.randomUUID(),
        startsAt,
        endsAt,
        billable: billable === true,
        ...(task && { taskId: task.id }),
        ...(text && { description: text }),
      });
      outcome = await submit(
        "POST",
        apiPath,
        body,
        uncertain,
        (data) => {
          const { id, duration } = confirmation(data, body);
          archive?.clear();
          const href = listPath + "/" + id;
          attempt.current = null;
          setRetryOnly(false);
          setSaved({ projectId, id });
          setTask(null);
          setDescription("");
          setStart(EMPTY_TIME);
          setEnd(EMPTY_TIME);
          setBillable(false);
          setNotice({ href, text: formatDuration(duration) });
        },
        describeIssue,
        controller.signal,
      );
      if (outcome === "unknown") setRetryOnly(true);
      if (!retryOnly && outcome === "invalid") attempt.current = null;
    }
    if (outcome === "rejected" && !controller.signal.aborted) {
      await checkAccess(AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])).catch(
        () => {
          // The access guard handles a role change. Keep the draft on a network failure.
        },
      );
    }
  }

  return (
    <form
      method="post"
      action={pagePath}
      onSubmit={saveEntry}
      aria-busy={pending}
      className="grid min-w-0 gap-4 rounded-lg border border-border p-4"
    >
      <noscript>
        <p className="text-sm">{SAVE_NO_SCRIPT}</p>
      </noscript>
      <MutationFeedback
        reloadOnUnknown={!!entry}
        alertId="time-entry-error"
        issue={issue}
        reloadLabel={reloadLabel}
        onReload={reload}
        pending={pending}
      />
      {projects && (retryOnly || blocked) && (
        <a href={listPath} className="text-sm underline">
          Check project time entries
        </a>
      )}
      {notice && (
        <p
          ref={message}
          role="status"
          tabIndex={-1}
          className="rounded-lg bg-accent p-3 text-sm text-accent-foreground"
        >
          {notice.href ? (
            <>
              Time entry saved.{" "}
              <a className="underline" href={notice.href}>
                View time entry · {notice.text}
              </a>
            </>
          ) : (
            notice.text
          )}
        </p>
      )}
      {status && status !== "restored" && (
        <div className="grid gap-2 text-sm">
          <p key={status.refusal} role="alert" tabIndex={-1} ref={archiveNotice}>
            This project was archived.
            {!retryOnly && " Copy your text, or save again after the project is restored."}
          </p>
          <a
            className="w-fit underline"
            href={`/app/workspaces/${access.workspaceId}/projects/${projectId}`}
          >
            Open archived project
          </a>
        </div>
      )}
      {recovery.retry}
      <fieldset disabled={disabled || retryOnly} className="grid min-w-0 gap-4 text-sm">
        {projects && (
          <EntryProject
            key={saved.id}
            projects={projects}
            projectId={projectId}
            choose={(id) => {
              if (id !== projectId) {
                setProject(id);
                setTask(null);
              }
            }}
          />
        )}
        {!entry?.sessionId && (
          <div className="grid min-w-0 items-start gap-4 sm:grid-cols-2">
            <TimerTask
              key={projectId + saved.id}
              workspaceId={access.workspaceId}
              projectId={projectId}
              checkAccess={checkAccess}
              task={task}
              choose={setTask}
            />
            <WorkDescription
              ref={descriptionRef}
              value={recovery.show ? description : ""}
              change={setDescription}
            />
          </div>
        )}
      </fieldset>
      <p id="time-entry-hint" className="text-sm text-muted-foreground">
        Enter local dates and times in {timeZone}. Use YYYY-MM-DD HH:mm:ss. Seconds are optional.
      </p>
      <fieldset disabled={disabled || retryOnly} className="grid min-w-0 gap-4 sm:grid-cols-2">
        <TimeField
          label="Start"
          state={start}
          invalid={invalidField === "Start"}
          onChangeText={(value) => changeFieldText("Start", value)}
          onSelectInstant={(selectedInstant) => setField("Start", { ...start, selectedInstant })}
        />
        <TimeField
          label="End"
          state={end}
          invalid={invalidField === "End"}
          onChangeText={(value) => changeFieldText("End", value)}
          onSelectInstant={(selectedInstant) => setField("End", { ...end, selectedInstant })}
        />
        <div className="grid gap-2 sm:col-span-2">
          {entry?.billable === null ? (
            <>
              <Label htmlFor="time-entry-billing">Billing status</Label>
              <select
                id="time-entry-billing"
                name="billing"
                value={String(billable)}
                onChange={(event) =>
                  setBillable(event.target.value === "null" ? null : event.target.value === "true")
                }
                className="h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring sm:w-fit md:text-sm"
              >
                <option value="null">Unreviewed</option>
                <option value="false">Non-billable</option>
                <option value="true">Billable</option>
              </select>
            </>
          ) : (
            <BillableCheckbox checked={billable === true} onChange={setBillable} />
          )}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={disabled}>
          {pending ? "Saving…" : entry ? "Save correction" : "Create time entry"}
        </Button>
        {(retryOnly && !blocked) || issue?.kind === "rejected" ? (
          <Button type="button" variant="outline" disabled={pending} onClick={reload}>
            {reloadLabel}
          </Button>
        ) : null}
      </div>
    </form>
  );
}
