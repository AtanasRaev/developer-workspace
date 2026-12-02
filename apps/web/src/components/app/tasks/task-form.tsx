"use client";

import type { TaskItem } from "@devws/contracts";
import {
  TASK_DESCRIPTION_MAX_CODE_POINTS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TITLE_MAX_LENGTH,
  TASK_TYPES,
  TaskDescription,
  TaskId,
  TaskPriority,
  TaskRevision,
  TaskStatus,
  TaskTitle,
  TaskType,
} from "@devws/contracts/task-values";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MutationFeedback, SAVE_NO_SCRIPT, useResourceMutation } from "../resource-mutation";
import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS, TASK_TYPE_LABELS } from "./task-labels";

type TaskFields = Pick<TaskItem, "title" | "description" | "type" | "priority" | "status">;
type EditableTask = TaskFields & Pick<TaskItem, "id" | "revision">;

const SELECT_CLASS =
  "h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:opacity-50 md:text-sm";

const DESCRIPTION_LIMIT = TASK_DESCRIPTION_MAX_CODE_POINTS.toLocaleString("en");

const INVALID_MESSAGES: Record<keyof TaskFields, string> = {
  title: "Enter a valid title.",
  description: `Enter a valid description of up to ${DESCRIPTION_LIMIT} Unicode code points.`,
  type: "Select a task type.",
  priority: "Select a priority.",
  status: "Select a status.",
};

function readTaskFields(
  form: HTMLFormElement,
): { invalid: keyof TaskFields } | { fields: TaskFields } {
  // FormData would replace an unpaired surrogate before the shared validator can reject it.
  const title = TaskTitle.safeParse(form.querySelector<HTMLInputElement>("#task-title")?.value);
  if (!title.success) return { invalid: "title" };

  const description = TaskDescription.safeParse(
    form.querySelector<HTMLTextAreaElement>("#task-description")?.value,
  );
  if (!description.success) return { invalid: "description" };

  const type = TaskType.safeParse(form.querySelector<HTMLSelectElement>("#task-type")?.value);
  if (!type.success) return { invalid: "type" };

  const priority = TaskPriority.safeParse(
    form.querySelector<HTMLSelectElement>("#task-priority")?.value,
  );
  if (!priority.success) return { invalid: "priority" };

  const status = TaskStatus.safeParse(form.querySelector<HTMLSelectElement>("#task-status")?.value);
  if (!status.success) return { invalid: "status" };

  return {
    fields: {
      title: title.data,
      description: description.data || null,
      type: type.data,
      priority: priority.data,
      status: status.data,
    },
  };
}

export function TaskForm({
  apiPath,
  pagePath,
  task,
}: {
  apiPath: string;
  pagePath: string;
  task?: EditableTask;
}) {
  const router = useRouter();
  const [navigating, startNavigation] = useTransition();
  const { issue, setIssue, pending, blocked, refresh, submit } = useResourceMutation(
    TaskId,
    TaskRevision,
  );
  const formRef = useRef<HTMLFormElement>(null);
  const attempt = useRef<(TaskFields & { creationKey: string }) | null>(null);
  const [invalidField, setInvalidField] = useState<keyof TaskFields>();
  const [unchanged, setUnchanged] = useState(false);
  const [retryOnly, setRetryOnly] = useState(false);
  const disabled = pending || blocked || navigating;

  async function saveTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;

    setUnchanged(false);
    setInvalidField(undefined);
    // Keep the entire request when the server could have saved it without a response.
    if (!task && attempt.current) {
      await createTask(attempt.current);
      return;
    }
    const result = readTaskFields(event.currentTarget);
    if ("invalid" in result) {
      setInvalidField(result.invalid);
      setIssue({ kind: "invalid", message: INVALID_MESSAGES[result.invalid] });
      return;
    }

    if (!task) {
      attempt.current = { ...result.fields, creationKey: crypto.randomUUID() };
      await createTask(attempt.current);
      return;
    }

    const { title, description, ...fields } = result.fields;
    // The browser removes line breaks from inputs and converts them to LF in textareas.
    const previousTitle = task.title.replace(/[\r\n]/g, "");
    const previousDescription = task.description?.replace(/\r\n?/g, "\n") ?? null;
    await submit(
      "PATCH",
      apiPath,
      {
        ...fields,
        revision: task.revision,
        ...(title === previousTitle ? {} : { title }),
        ...(description === previousDescription ? {} : { description }),
      },
      "The task or project changed. Reload the task before you edit again.",
      (saved) => {
        setUnchanged(saved.revision === task.revision);
        if (saved.revision === task.revision) formRef.current?.reset();
        refresh();
      },
    );
  }

  async function createTask(payload: TaskFields & { creationKey: string }) {
    const outcome = await submit(
      "POST",
      apiPath,
      payload,
      "The request may already be saved, or the project changed. Reload the tasks to check the result.",
      (saved) => startNavigation(() => router.push(`${pagePath}/${saved.id}`)),
    );
    if (outcome === "unknown") setRetryOnly(true);
    if (!retryOnly && (outcome === "invalid" || outcome === "rejected")) attempt.current = null;
  }

  function reload() {
    attempt.current = null;
    setRetryOnly(false);
    setUnchanged(false);
    formRef.current?.reset();
    refresh(task ? undefined : pagePath);
  }

  return (
    <form
      ref={formRef}
      method="post"
      action={pagePath}
      onSubmit={saveTask}
      aria-busy={pending || navigating}
      className="grid min-w-0 gap-4 rounded-lg border border-border p-4"
    >
      <noscript>
        <p className="text-sm">{SAVE_NO_SCRIPT}</p>
      </noscript>
      <MutationFeedback
        issue={issue}
        reloadLabel={task ? "Reload task" : "Reload tasks"}
        onReload={reload}
        pending={pending}
      />
      {unchanged ? (
        <p role="status" className="text-sm">
          No changes to save.
        </p>
      ) : null}
      <fieldset disabled={disabled || retryOnly} className="grid min-w-0 gap-4">
        <div className="grid min-w-0 gap-2">
          <Label htmlFor="task-title">Title</Label>
          <Input
            id="task-title"
            name="title"
            defaultValue={task?.title}
            required
            maxLength={TASK_TITLE_MAX_LENGTH}
            autoComplete="off"
            aria-invalid={invalidField === "title" || undefined}
          />
        </div>
        <div className="grid min-w-0 gap-2">
          <Label htmlFor="task-description">Description</Label>
          <textarea
            id="task-description"
            name="description"
            defaultValue={task?.description ?? ""}
            rows={5}
            aria-describedby="task-description-hint"
            aria-invalid={invalidField === "description" || undefined}
            className="w-full min-w-0 rounded-lg border border-input bg-background px-3 py-2 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:opacity-50 aria-invalid:border-destructive md:text-sm"
          />
          <p id="task-description-hint" className="text-sm text-muted-foreground">
            Use up to {DESCRIPTION_LIMIT} Unicode code points.
          </p>
        </div>
        <div className="grid min-w-0 gap-3 sm:grid-cols-3">
          <div className="grid min-w-0 gap-2">
            <Label htmlFor="task-type">Type</Label>
            <select
              id="task-type"
              name="type"
              defaultValue={task?.type ?? ""}
              required
              aria-invalid={invalidField === "type" || undefined}
              className={SELECT_CLASS}
            >
              <option value="">Select a type</option>
              {TASK_TYPES.map((type) => (
                <option key={type} value={type}>
                  {TASK_TYPE_LABELS[type]}
                </option>
              ))}
            </select>
          </div>
          <div className="grid min-w-0 gap-2">
            <Label htmlFor="task-priority">Priority</Label>
            <select
              id="task-priority"
              name="priority"
              defaultValue={task?.priority ?? "NORMAL"}
              aria-invalid={invalidField === "priority" || undefined}
              className={SELECT_CLASS}
            >
              {TASK_PRIORITIES.map((priority) => (
                <option key={priority} value={priority}>
                  {TASK_PRIORITY_LABELS[priority]}
                </option>
              ))}
            </select>
          </div>
          <div className="grid min-w-0 gap-2">
            <Label htmlFor="task-status">Status</Label>
            <select
              id="task-status"
              name="status"
              defaultValue={task?.status ?? "TODO"}
              aria-invalid={invalidField === "status" || undefined}
              className={SELECT_CLASS}
            >
              {TASK_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {TASK_STATUS_LABELS[status]}
                </option>
              ))}
            </select>
          </div>
        </div>
      </fieldset>
      <Button type="submit" className="w-fit" disabled={disabled}>
        {pending || navigating ? "Saving…" : task ? "Save task" : "Create task"}
      </Button>
    </form>
  );
}
