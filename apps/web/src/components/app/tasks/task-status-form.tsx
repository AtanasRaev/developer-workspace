"use client";

import { TASK_STATUSES, TaskId, TaskRevision, TaskStatus } from "@devws/contracts/task-values";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { MutationFeedback, SAVE_NO_SCRIPT, useResourceMutation } from "../resource-mutation";
import { TASK_STATUS_LABELS } from "./task-labels";

export function TaskStatusForm({
  apiPath,
  pagePath,
  revision,
  currentStatus,
}: {
  apiPath: string;
  pagePath: string;
  revision: number;
  currentStatus: TaskStatus;
}) {
  const [status, setStatus] = useState(currentStatus);
  const { issue, pending, blocked, refresh, submit } = useResourceMutation(TaskId, TaskRevision);

  return (
    <form
      action={pagePath}
      method="post"
      className="grid max-w-md gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(
          "PATCH",
          apiPath,
          { revision, status },
          "The task or project has changed. Reload the task.",
          () => refresh(),
        );
      }}
    >
      <label htmlFor="team-task-status" className="text-sm font-medium">
        Change status
      </label>
      <select
        id="team-task-status"
        value={status}
        onChange={(event) => setStatus(TaskStatus.parse(event.target.value))}
        disabled={pending || blocked}
        className="min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm"
        aria-describedby={issue ? "task-status-issue" : undefined}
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
      <MutationFeedback
        issue={issue}
        pending={pending}
        reloadLabel="Reload task"
        onReload={() => {
          setStatus(currentStatus);
          refresh();
        }}
        alertId="task-status-issue"
      />
      <Button
        type="submit"
        className="w-fit"
        disabled={pending || blocked || status === currentStatus}
      >
        {pending ? "Saving…" : "Save status"}
      </Button>
    </form>
  );
}
