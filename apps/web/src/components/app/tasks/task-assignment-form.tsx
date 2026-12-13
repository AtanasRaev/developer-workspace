"use client";

import type { TaskAssignee } from "@devws/contracts";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { MutationFeedback, SAVE_NO_SCRIPT, useApiMutation } from "../resource-mutation";

export function TaskAssignmentForm({
  apiPath,
  pagePath,
  assignee,
  members,
}: {
  apiPath: string;
  pagePath: string;
  assignee: TaskAssignee | null;
  members: TaskAssignee[];
}) {
  const [userId, setUserId] = useState(assignee?.userId ?? "");
  const { issue, pending, blocked, refresh, submit } = useApiMutation((data) => {
    if (typeof data !== "object" || data === null || !("assignee" in data)) {
      throw new Error("Missing assignee.");
    }
    const saved = data.assignee;
    if (userId === "" && saved === null) return;
    if (
      typeof saved !== "object" ||
      saved === null ||
      !("userId" in saved) ||
      saved.userId !== userId
    ) {
      throw new Error("Unexpected assignee.");
    }
  });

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
          { userId: userId || null },
          "The project or Team membership has changed. Reload the task.",
          () => refresh(),
        );
      }}
    >
      <label htmlFor="task-assignee" className="text-sm font-medium">
        Assign to
      </label>
      <select
        id="task-assignee"
        value={userId}
        onChange={(event) => setUserId(event.target.value)}
        disabled={pending || blocked}
        className="min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm"
        aria-describedby={issue ? "task-assignment-issue" : undefined}
      >
        <option value="">Unassigned</option>
        {members.map((member) => (
          <option key={member.userId} value={member.userId}>
            {member.name}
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
          setUserId(assignee?.userId ?? "");
          refresh();
        }}
        alertId="task-assignment-issue"
      />
      <Button
        type="submit"
        className="w-fit"
        disabled={pending || blocked || userId === (assignee?.userId ?? "")}
      >
        {pending ? "Saving…" : "Save assignment"}
      </Button>
    </form>
  );
}
