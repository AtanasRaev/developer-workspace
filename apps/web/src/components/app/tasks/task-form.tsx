"use client";
import { TaskId, TaskRevision } from "@devws/contracts/task-values";
import {
  TaskInputs,
  readTaskFields,
  INVALID_MESSAGES,
  type TaskFields,
  type EditableTask,
} from "./task-fields";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { MutationFeedback, SAVE_NO_SCRIPT, useResourceMutation } from "../resource-mutation";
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
      <TaskInputs disabled={disabled || retryOnly} task={task} invalidField={invalidField} />
      <Button type="submit" className="w-fit" disabled={disabled}>
        {pending || navigating ? "Saving…" : task ? "Save task" : "Create task"}
      </Button>
    </form>
  );
}
