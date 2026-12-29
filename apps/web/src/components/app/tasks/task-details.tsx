"use client";

import type { TaskAssignee, TaskItem } from "@devws/contracts";
import { MAX_TASK_REVISION } from "@devws/contracts/task-values";
import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useTransition,
  type FormEvent,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { MutationFeedback, SAVE_NO_SCRIPT, useApiMutation } from "../resource-mutation";
import { archiveNotice } from "./archive";
import { TaskAssignmentForm } from "./task-assignment-form";
import { INVALID_MESSAGES, readTaskFields, TaskInputs, type TaskFields } from "./task-fields";
import { TaskStatusForm } from "./task-status-form";

function changedFields(task: TaskFields, values: TaskFields) {
  // Native controls remove title line breaks and normalize textarea line endings.
  const previous = {
    ...task,
    title: task.title.replace(/[\r\n]/g, ""),
    description: task.description?.replace(/\r\n?/g, "\n") ?? null,
  };
  return Object.fromEntries(
    Object.entries(values).filter(([key, value]) => previous[key as keyof TaskFields] !== value),
  );
}

function confirmsUpdate(data: unknown, task: TaskItem, changes: Partial<TaskFields>) {
  return (
    data &&
    typeof data === "object" &&
    "id" in data &&
    data.id === task.id &&
    "revision" in data &&
    data.revision === task.revision + 1 &&
    Object.entries(changes).every(([key, value]) => Reflect.get(data, key) === value)
  );
}

export function TaskDetails({
  task,
  apiPath,
  pagePath,
  owner,
  memberId,
  members,
  projectArchived,
  summary,
  properties,
}: {
  task: TaskItem;
  apiPath: string;
  pagePath: string;
  owner: boolean;
  memberId?: string;
  members: TaskAssignee[] | null;
  projectArchived: boolean;
  summary: ReactNode;
  properties: ReactNode;
}) {
  const { issue, setIssue, pending, blocked, refresh, submit } = useApiMutation((data) => data, {
    timeout: 30_000,
    unknownMessage: "We could not confirm the change. Reload the task to see the result.",
  });
  const [notice, setNotice] = useState<{ text: string }>();
  const message = useRef<HTMLParagraphElement>(null);
  const [invalid, setInvalid] = useState<keyof TaskFields>();
  const [draft, setDraft] = useState<TaskItem>();
  const [formKey, setFormKey] = useState(0);
  const [reloading, startReload] = useTransition();
  const form = useRef<HTMLFormElement>(null);
  const request = useRef<AbortController | null>(null);
  const active = !projectArchived && !task.archivedAt;
  const mine = memberId && task.assignee?.userId === memberId;
  const canEdit = task.revision < MAX_TASK_REVISION;
  const disabled = pending || reloading || blocked || issue?.kind === "unknown";
  const archiveBlocked = active && !!draft;

  const restore = useEffectEvent((event: PageTransitionEvent) => {
    if (!event.persisted) return;
    // The link controls refresh their own interrupted writes.
    if (request.current?.signal.aborted || draft || issue) refresh();
    request.current = null;
    setDraft(undefined);
    setInvalid(undefined);
    setNotice(undefined);
  });

  useLayoutEffect(() => {
    const current = form.current;
    function leave() {
      request.current?.abort();
      current?.reset();
    }
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", restore);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", restore);
      leave();
    };
  }, [active, owner, formKey]);
  useLayoutEffect(() => {
    if (formKey) document.querySelector<HTMLElement>("#main-content h1")?.focus();
  }, [formKey]);
  useLayoutEffect(() => {
    if (notice) message.current?.focus();
  }, [notice]);

  function reload() {
    startReload(async () => {
      // Check the task before router.refresh(), which can navigate away on a network error.
      const controller = new AbortController();
      request.current = controller;
      try {
        const response = await fetch(apiPath, {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]),
        });
        if (
          !response.ok ||
          (await response.json()).data?.id !== task.id ||
          controller.signal.aborted
        )
          return;
      } catch {
        return;
      } finally {
        if (request.current === controller) request.current = null;
      }
      // Commit the reset and the new server values together.
      startReload(() => {
        setDraft(undefined);
        setInvalid(undefined);
        setFormKey((value) => value + 1);
        refresh();
      });
    });
  }

  function save(path: string, body: object, confirm: (data: unknown) => string | undefined) {
    if (disabled) return;
    setNotice(undefined);
    const controller = new AbortController();
    request.current = controller;
    void submit(
      "PATCH",
      apiPath + path,
      body,
      "The server reported a conflict. Reload task replaces your entries with the saved values.",
      (data) => {
        const text = confirm(data);
        if (!text) throw new Error("Unexpected task response.");
        if (!path) setDraft(undefined);
        setNotice({ text });
        refresh();
      },
      undefined,
      controller.signal,
    ).finally(() => {
      if (!controller.signal.aborted && request.current === controller) request.current = null;
    });
  }

  function assign(userId: string | null) {
    save("/assignee", { userId }, (data) => {
      if (!data || typeof data !== "object" || !("assignee" in data)) return;
      const saved = data.assignee;
      if (saved === null && userId === null) return "Task is unassigned.";
      if (
        saved &&
        typeof saved === "object" &&
        "userId" in saved &&
        saved.userId === userId &&
        "name" in saved &&
        typeof saved.name === "string"
      )
        return "Assigned to " + saved.name + ".";
    });
  }

  function update(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;
    setNotice(undefined);
    setInvalid(undefined);
    const result = readTaskFields(event.currentTarget);
    if ("invalid" in result) {
      setInvalid(result.invalid);
      setIssue({ kind: "invalid", message: INVALID_MESSAGES[result.invalid] });
      return;
    }
    const original = draft ?? task;
    const changes = changedFields(original, result.fields);
    if (!Object.keys(changes).length) {
      event.currentTarget.reset();
      setDraft(undefined);
      setIssue(null);
      setNotice({ text: "No changes to save." });
      return;
    }
    save("", { revision: original.revision, ...changes }, (data) => {
      if (confirmsUpdate(data, original, changes)) return "Task saved.";
    });
  }

  return (
    <>
      {pending && <p role="status">Saving…</p>}
      {notice && (
        <p
          role="status"
          tabIndex={-1}
          ref={message}
          className="rounded-lg border bg-card p-3 text-sm"
        >
          {notice.text}
        </p>
      )}
      <MutationFeedback
        issue={issue}
        pending={pending || reloading}
        reloadLabel="Reload task"
        reloadOnUnknown
        onReload={reload}
      />
      <div
        key={formKey}
        className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,1fr)_19rem] lg:items-start"
      >
        {summary}
        <div className="grid min-w-0 gap-5 rounded-xl border bg-card p-5 text-sm lg:col-start-2 lg:row-span-2 lg:row-start-1">
          {properties}
          {task.assignee !== undefined && (
            <section aria-labelledby="task-assignment" className="grid min-w-0 gap-3 border-t pt-4">
              <h2 id="task-assignment" className="font-semibold">
                Assignee
              </h2>
              <p>{task.assignee?.name ?? "Unassigned"}</p>
              {task.completedAssignees?.length ? (
                <p>
                  Previous assignees on completed work:{" "}
                  {task.completedAssignees.map(({ name }) => name).join(", ")}
                </p>
              ) : null}
              {members && (
                <TaskAssignmentForm
                  key={task.assignee?.userId ?? ""}
                  pagePath={pagePath}
                  members={members}
                  current={task.assignee?.userId ?? ""}
                  disabled={disabled}
                  save={assign}
                />
              )}
              {active &&
                memberId &&
                (mine ? (
                  <>
                    {canEdit && (
                      <TaskStatusForm
                        key={task.revision}
                        pagePath={pagePath}
                        currentStatus={task.status}
                        disabled={disabled}
                        save={(status) =>
                          save("/status", { revision: task.revision, status }, (data) =>
                            confirmsUpdate(data, task, { status }) ? "Status saved." : undefined,
                          )
                        }
                      />
                    )}
                    <Button variant="outline" disabled={disabled} onClick={() => assign(null)}>
                      Give back
                    </Button>
                  </>
                ) : task.assignee ? (
                  <p>Only the assignee or the Owner can change the status.</p>
                ) : (
                  <Button disabled={disabled} onClick={() => assign(memberId)}>
                    Take task
                  </Button>
                ))}
            </section>
          )}
          {owner && !projectArchived && canEdit && (
            <div className="grid gap-2">
              {archiveBlocked && <p id="archive-hint">Save or cancel your edits first.</p>}
              <Button
                variant="outline"
                disabled={disabled || archiveBlocked}
                aria-describedby={archiveBlocked ? "archive-hint" : undefined}
                onClick={() =>
                  save("", { revision: task.revision, archive: !task.archivedAt }, (data) =>
                    archiveNotice(task, data),
                  )
                }
              >
                {task.archivedAt ? "Restore task" : "Archive task"}
              </Button>
            </div>
          )}
        </div>
        {active && owner && canEdit && (
          <section
            aria-labelledby="edit-task"
            className="grid min-w-0 gap-4 rounded-xl border bg-card p-5"
          >
            <h2 id="edit-task" className="font-semibold">
              Edit task
            </h2>
            <form
              ref={form}
              method="post"
              action={pagePath}
              noValidate
              onChange={() => setDraft(draft ?? task)}
              onSubmit={update}
              className="grid min-w-0 gap-4"
            >
              <noscript>
                <p>{SAVE_NO_SCRIPT}</p>
              </noscript>
              <TaskInputs
                key={(draft ?? task).revision}
                task={draft ?? task}
                disabled={pending || reloading}
                invalidField={invalid}
              />
              <div className="flex flex-wrap justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  disabled={disabled}
                  onClick={() => {
                    form.current?.reset();
                    setDraft(undefined);
                    setInvalid(undefined);
                    setIssue(null);
                    setNotice({ text: "Edits canceled." });
                  }}
                >
                  Cancel
                </Button>
                <Button type="submit" disabled={disabled}>
                  Save task
                </Button>
              </div>
            </form>
          </section>
        )}
      </div>
    </>
  );
}
