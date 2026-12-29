"use client";
import { TaskId, TaskRevision } from "@devws/contracts/task-values";
import { TaskInputs, readTaskFields, INVALID_MESSAGES, type TaskFields } from "./task-fields";
import { useRouter } from "next/navigation";
import { type FormEvent, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { MutationFeedback, SAVE_NO_SCRIPT, useResourceMutation } from "../resource-mutation";
export function TaskForm({ apiPath, pagePath }: { apiPath: string; pagePath: string }) {
  const router = useRouter();
  const [navigating, startNavigation] = useTransition();
  const { issue, setIssue, pending, blocked, refresh, submit } = useResourceMutation(
    TaskId,
    TaskRevision,
  );
  const formRef = useRef<HTMLFormElement>(null);
  const attempt = useRef<(TaskFields & { creationKey: string }) | null>(null);
  const [invalidField, setInvalidField] = useState<keyof TaskFields>();
  const [retryOnly, setRetryOnly] = useState(false);
  const disabled = pending || blocked || navigating;

  async function saveTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled) return;

    setInvalidField(undefined);
    // Keep the entire request when the server could have saved it without a response.
    if (attempt.current) {
      await createTask(attempt.current);
      return;
    }
    const result = readTaskFields(event.currentTarget);
    if ("invalid" in result) {
      setInvalidField(result.invalid);
      setIssue({ kind: "invalid", message: INVALID_MESSAGES[result.invalid] });
      return;
    }

    attempt.current = { ...result.fields, creationKey: crypto.randomUUID() };
    await createTask(attempt.current);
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
    formRef.current?.reset();
    refresh(pagePath);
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
        reloadLabel="Reload tasks"
        onReload={reload}
        pending={pending}
      />
      <TaskInputs disabled={disabled || retryOnly} invalidField={invalidField} />
      <Button type="submit" className="w-fit" disabled={disabled}>
        {pending || navigating ? "Saving…" : "Create task"}
      </Button>
    </form>
  );
}
