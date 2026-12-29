import type { TaskAssignee } from "@devws/contracts";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { SAVE_NO_SCRIPT } from "../resource-mutation";
import { distinctNames } from "../task-directory/choices";

export function TaskAssignmentForm({
  pagePath,
  current,
  members,
  disabled,
  save,
}: {
  pagePath: string;
  current: string;
  members: TaskAssignee[];
  disabled: boolean;
  save: (userId: string | null) => void;
}) {
  const [userId, setUserId] = useState(current);
  const choices = distinctNames([
    { id: "", name: "Unassigned" },
    ...members.map(({ userId: id, name }) => ({ id, name })),
  ]);
  return (
    <form
      autoComplete="off"
      action={pagePath}
      method="post"
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        save(userId || null);
      }}
    >
      <label htmlFor="task-assignee" className="font-medium">
        Assign to
      </label>
      <select
        id="task-assignee"
        value={userId}
        onChange={(event) => setUserId(event.target.value)}
        disabled={disabled}
        className="min-w-0 rounded-lg border border-input bg-background px-3 py-2"
      >
        {choices.map(({ id, name }) => (
          <option key={id} value={id}>
            {id ? name : "Unassigned"}
          </option>
        ))}
      </select>
      <noscript>
        <p>{SAVE_NO_SCRIPT}</p>
      </noscript>
      <Button
        type="submit"
        variant="outline"
        className="w-fit"
        disabled={disabled || userId === current}
      >
        Save assignment
      </Button>
    </form>
  );
}
