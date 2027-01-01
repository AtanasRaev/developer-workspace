"use client";

import type { TaskItem } from "@devws/contracts";
import {
  TASK_DESCRIPTION_MAX_CODE_POINTS,
  TASK_PRIORITIES,
  TASK_STATUSES,
  TASK_TITLE_MAX_LENGTH,
  TASK_TYPES,
  TaskDescription,
  TaskPriority,
  TaskStatus,
  TaskTitle,
  TaskType,
} from "@devws/contracts/task-values";
import type { ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TASK_PRIORITY_LABELS, TASK_STATUS_LABELS, TASK_TYPE_LABELS } from "./task-labels";

export type TaskFields = Pick<TaskItem, "title" | "description" | "type" | "priority" | "status">;
export type EditableTask = TaskFields & Pick<TaskItem, "id" | "revision">;

const SELECT_CLASS =
  "h-9 w-full min-w-0 rounded-lg border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:opacity-50 md:text-sm";

const DESCRIPTION_LIMIT = TASK_DESCRIPTION_MAX_CODE_POINTS.toLocaleString("en");

export const INVALID_MESSAGES: Record<keyof TaskFields, string> = {
  title: "Enter a valid title.",
  description: `Enter a valid description of up to ${DESCRIPTION_LIMIT} Unicode code points.`,
  type: "Select a task type.",
  priority: "Select a priority.",
  status: "Select a status.",
};

export function readTaskFields(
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

export function TaskInputs({
  disabled,
  task,
  onEdit,
  invalidField,
  error,
}: {
  disabled: boolean;
  task?: TaskFields;
  onEdit: (changed: boolean) => void;
  invalidField?: string;
  error?: ReactNode;
}) {
  return (
    <fieldset
      onChange={(event) => {
        const fields = new FormData(event.currentTarget.form!);
        onEdit(
          fields.get("title") !== (task?.title ?? "").replace(/[\r\n]/g, "") ||
            fields.get("description") !== (task?.description ?? "").replace(/\r\n?/g, "\n") ||
            fields.get("type") !== (task?.type ?? "") ||
            fields.get("priority") !== (task?.priority ?? "NORMAL") ||
            fields.get("status") !== (task?.status ?? "TODO"),
        );
      }}
      disabled={disabled}
      className="grid min-w-0 gap-4"
    >
      <div className="grid min-w-0 gap-2">
        <Label htmlFor="task-title">Title</Label>
        <Input
          id="task-title"
          name="title"
          defaultValue={task?.title}
          required
          maxLength={TASK_TITLE_MAX_LENGTH}
          autoComplete="off"
          aria-describedby={invalidField === "title" && error ? "field-issue" : undefined}
          aria-invalid={invalidField === "title" || undefined}
        />
        {invalidField === "title" && error}
      </div>
      <div className="grid min-w-0 gap-2">
        <Label htmlFor="task-description">Description</Label>
        <textarea
          id="task-description"
          name="description"
          defaultValue={task?.description ?? ""}
          rows={5}

          aria-describedby={
            invalidField === "description" && error ? "field-issue" : "task-description-hint"
          }
          aria-invalid={invalidField === "description" || undefined}
          className="w-full min-w-0 rounded-lg border border-input bg-background px-3 py-2 text-base outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:opacity-50 aria-invalid:border-destructive md:text-sm"
        />
        {invalidField === "description" && error}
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
            aria-describedby={invalidField === "type" && error ? "field-issue" : undefined}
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
          {invalidField === "type" && error}
        </div>
        <div className="grid min-w-0 gap-2">
          <Label htmlFor="task-priority">Priority</Label>
          <select
            id="task-priority"
            name="priority"
            defaultValue={task?.priority ?? "NORMAL"}
            aria-describedby={invalidField === "priority" && error ? "field-issue" : undefined}
            aria-invalid={invalidField === "priority" || undefined}
            className={SELECT_CLASS}
          >
            {TASK_PRIORITIES.map((priority) => (
              <option key={priority} value={priority}>
                {TASK_PRIORITY_LABELS[priority]}
              </option>
            ))}
          </select>
          {invalidField === "priority" && error}
        </div>
        <div className="grid min-w-0 gap-2">
          <Label htmlFor="task-status">Status</Label>
          <select
            id="task-status"
            name="status"
            defaultValue={task?.status ?? "TODO"}
            aria-describedby={invalidField === "status" && error ? "field-issue" : undefined}
            aria-invalid={invalidField === "status" || undefined}
            className={SELECT_CLASS}
          >
            {TASK_STATUSES.map((status) => (
              <option key={status} value={status}>
                {TASK_STATUS_LABELS[status]}
              </option>
            ))}
          </select>
          {invalidField === "status" && error}
        </div>
      </div>
    </fieldset>
  );
}
