"use client";
import type {
  CompletedTimerSessionDetail,
  TimerSnapshot,
  UpdateCompletedTimerSessionInput,
} from "@devws/contracts";
import { useRouter } from "next/navigation";
import { useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { MutationFeedback, SAVE_NO_SCRIPT, useApiMutation } from "../resource-mutation";
import { useHydrated } from "../use-hydrated";
import { useLeaveWarning } from "./use-leave-warning";
import { TimerTask, WorkDescription } from "./timer-task";
import { useWorkAccess, type WorkAccess } from "./work-access";

type Details = Pick<CompletedTimerSessionDetail, "id" | "revision" | "task" | "description">;
type Draft = {
  base: Details;
  task: NonNullable<TimerSnapshot["task"]> | null;
  description: string;
};

function changes({ base, task, description }: Draft) {
  const body: UpdateCompletedTimerSessionInput = { revision: base.revision };
  if (task?.id !== base.task?.id) body.taskId = task?.id ?? null;
  const text = description.trim() || null;
  if (text !== base.description) body.description = text;
  return body;
}

function confirmed(data: unknown, draft: Draft) {
  if (!data || typeof data !== "object") return false;
  const result = data as Partial<Details>;
  return (
    result.id === draft.base.id &&
    result.revision === draft.base.revision + 1 &&
    result.description === (draft.description.trim() || null) &&
    (draft.task ? result.task?.id === draft.task.id : result.task === null)
  );
}

export function SessionDetails({
  saved,
  team,
  editable,
  access,
  projectId,
  apiPath,
  children,
}: {
  saved: Details;
  team: boolean;
  editable: boolean;
  access: WorkAccess;
  projectId: string;
  apiPath: string;
  children: ReactNode;
}) {
  const checkAccess = useWorkAccess(access);
  const router = useRouter();
  const ready = useHydrated();
  const [draft, setDraft] = useState<Draft>();
  const [notice, setNotice] = useState("");
  const message = useRef<HTMLParagraphElement>(null);
  const description = useRef<HTMLInputElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const request = useRef<AbortController | null>(null);
  const { issue, setIssue, blocked, pending, refresh, submit } = useApiMutation((data) => data, {
    timeout: 30000,
    unknownMessage:
      "We could not confirm the change. Reload the session to see the result. You will lose unsaved entries.",
  });
  const locked = blocked || issue?.kind === "unknown" || issue?.kind === "rejected";
  const edited =
    !!draft &&
    (draft.task?.id !== draft.base.task?.id ||
      draft.description !== (draft.base.description ?? ""));
  const reload = useLeaveWarning(editable && issue?.kind !== "rejected" && edited);
  const verify = useEffectEvent(async (signal: AbortSignal) => {
    try {
      await checkAccess(signal);
    } catch {
      // The workspace guard handles loss of access. A network error must keep the draft.
    }
  });
  useLayoutEffect(() => {
    let check: AbortController | undefined;
    function focus() {
      if (document.hidden) return;
      check?.abort();
      check = new AbortController();
      void verify(AbortSignal.any([check.signal, AbortSignal.timeout(30000)]));
    }
    function restore(event: PageTransitionEvent) {
      if (!event.persisted) return;
      document.body.hidden = true;
      reload();
    }
    function leave() {
      request.current?.abort();
      check?.abort();
    }
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    window.addEventListener("pageshow", restore);
    window.addEventListener("pagehide", leave);
    return () => {
      leave();
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
      window.removeEventListener("pageshow", restore);
      window.removeEventListener("pagehide", leave);
    };
  }, [reload]);
  useLayoutEffect(() => {
    if (notice) message.current?.focus();
  }, [notice]);
  const editing = !!draft;
  const readOnly = !editable || locked;
  useLayoutEffect(() => {
    if (editing) description.current?.focus();
  }, [editing]);

  function save() {
    if (!draft || !editable || pending || locked) return;
    const body = changes(draft);
    if (body.description === undefined && body.taskId === undefined) return;
    const controller = new AbortController();
    request.current = controller;
    void submit(
      "PATCH",
      apiPath,
      body,
      "The server reported a conflict. Check the saved values above. Copy any text you need before you reload. Reload replaces your entries.",
      (data) => {
        if (!confirmed(data, draft)) throw new Error("Unexpected session response.");
        setDraft(undefined);
        setNotice("Session details saved.");
        refresh();
      },
      (status, code) =>
        status === 400
          ? "Enter one line of up to 200 characters."
          : code === "task_archived"
            ? "This task is archived. Select another task or remove the task."
            : undefined,
      controller.signal,
    ).then((result) => {
      if (!controller.signal.aborted && (result === "conflict" || result === "rejected"))
        router.refresh();
    });
  }
  return (
    <section className="grid min-w-0 gap-4 rounded-xl border bg-card p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Session details</h2>
        {editable && !draft && (
          <Button
            ref={edit}
            variant="outline"
            disabled={!ready || pending}
            onClick={() => {
              setNotice("");
              setDraft({ base: saved, task: saved.task, description: saved.description ?? "" });
            }}
          >
            Edit details
          </Button>
        )}
      </div>
      {children}
      {notice && (
        <p ref={message} role="status" tabIndex={-1}>
          {notice}
        </p>
      )}
      {draft && (
        <form
          className="grid min-w-0 gap-4 border-t pt-4"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <fieldset disabled={pending} className="grid min-w-0 gap-4 sm:grid-cols-2">
            <legend className="mb-3 font-semibold">Edit details</legend>
            {readOnly ? (
              <p>Task · {draft.task?.title ?? "No task"}</p>
            ) : (
              <TimerTask
                workspaceId={access.workspaceId}
                projectId={projectId}
                checkAccess={checkAccess}
                task={draft.task}
                choose={(task) => setDraft({ ...draft, task })}
              />
            )}
            <WorkDescription
              readOnly={readOnly}
              inputRef={description}
              value={draft.description}
              change={(value) => setDraft({ ...draft, description: value })}
              hint={team ? "The Team Owner can read this." : undefined}
            />
          </fieldset>
          <MutationFeedback
            issue={issue}
            reloadOnUnknown
            reloadLabel="Reload session"
            onReload={reload}
            pending={pending}
          />
          {(issue?.kind === "rejected" || (!editable && !locked)) && (
            <Button variant="outline" onClick={reload}>
              Reload session
            </Button>
          )}
          {!readOnly && (
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={pending || Object.keys(changes(draft)).length === 1}>
                Save details
              </Button>
              <Button
                variant="outline"
                disabled={pending}
                onClick={() => {
                  setIssue(null);
                  setDraft(undefined);
                  requestAnimationFrame(() => edit.current?.focus());
                }}
              >
                Cancel
              </Button>
            </div>
          )}
        </form>
      )}
      {editable && <noscript>{SAVE_NO_SCRIPT}</noscript>}
    </section>
  );
}
