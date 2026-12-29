import { TASK_STATUSES, TaskStatus } from "@devws/contracts/task-values";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { SAVE_NO_SCRIPT } from "../resource-mutation";
import { TASK_STATUS_LABELS } from "./task-labels";

export function TaskStatusForm({
  pagePath,
  currentStatus,
  disabled,
  save,
}: {
  pagePath: string;
  currentStatus: TaskStatus;
  disabled: boolean;
  save: (status: TaskStatus) => void;
}) {
  const [status, setStatus] = useState(currentStatus);
  return (
    <form
      autoComplete="off"
      action={pagePath}
      method="post"
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        save(status);
      }}
    >
      <label htmlFor="team-task-status" className="font-medium">
        Change status
      </label>
      <select
        id="team-task-status"
        value={status}
        onChange={(event) => setStatus(TaskStatus.parse(event.target.value))}
        disabled={disabled}
        className="min-w-0 rounded-lg border border-input bg-background px-3 py-2"
      >
        {TASK_STATUSES.map((value) => (
          <option key={value} value={value}>
            {TASK_STATUS_LABELS[value]}
          </option>
        ))}
      </select>
      <noscript>
        <p>{SAVE_NO_SCRIPT}</p>
      </noscript>
      <Button type="submit" className="w-fit" disabled={disabled || status === currentStatus}>
        Save status
      </Button>
    </form>
  );
}
