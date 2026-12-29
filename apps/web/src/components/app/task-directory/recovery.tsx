"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { AccessDenied } from "../workspace-access";
import type { Write, writeTask } from "./change";

function draft() {
  return {
    title: document.querySelector<HTMLInputElement>("#task-title")?.value ?? "",
    description: document.querySelector<HTMLTextAreaElement>("#task-description")?.value ?? "",
  };
}

type Attempt = ReturnType<typeof draft> & { outcome: Promise<string> };
function Recovery({
  signedOut,
  title,
  description,
  outcome,
}: Partial<Attempt> & { signedOut: boolean }) {
  const [message, setMessage] = useState(outcome ? "Saving…" : "");
  useEffect(() => {
    void outcome?.then(setMessage);
  }, [outcome]);
  return (
    <main
      id="main-content"
      className="mx-auto mt-8 grid max-w-lg gap-4 rounded-xl border bg-card p-5 wrap-anywhere shadow-sm"
    >
      <h1 className="text-lg font-semibold" tabIndex={-1} ref={(node) => node?.focus()}>
        {signedOut ? "You are signed out. Sign in again." : "Your workspace access changed."}
      </h1>
      {outcome && <p role="status">{message}</p>}
      {(title || description) && (
        <>
          <p>Copy your text before you leave this page.</p>
          <dl className="grid gap-2">
            {title && (
              <>
                <dt className="font-medium">Title</dt>
                <dd className="rounded-lg bg-muted p-3 whitespace-pre-wrap select-text">{title}</dd>
              </>
            )}
            {description && (
              <>
                <dt className="font-medium">Description</dt>
                <dd className="rounded-lg bg-muted p-3 whitespace-pre-wrap select-text">
                  {description}
                </dd>
              </>
            )}
          </dl>
        </>
      )}
      <Button className="justify-self-start" onClick={() => location.reload()}>
        Reload page
      </Button>
    </main>
  );
}

function useTaskAccess() {
  const clear = useContext(AccessDenied);
  const attempt = useRef<Attempt | undefined>(undefined);
  const denied = useRef(false);
  const deny = useCallback(
    (notice: string) => {
      if (denied.current) return;
      denied.current = true;
      const text = draft();
      const values = document.getElementById("task-title")
        ? { ...text, outcome: attempt.current?.outcome }
        : (attempt.current ?? text);
      clear?.(
        notice,
        values.title || values.description || attempt.current ? (
          <Recovery {...values} signedOut={notice.startsWith("You are signed out")} />
        ) : undefined,
      );
    },
    [clear],
  );

  function track(write: Write, response: ReturnType<typeof writeTask>) {
    // The frame can disappear before the write finishes. Keep only text and a safe result.
    const kind = write.kind;
    const outcome = response.then((result) => {
      if (result.kind === "unknown") return "We could not confirm the change.";
      if (result.kind === "refused" && result.saved) return result.message;
      if (result.kind !== "confirmed") return "The change was refused.";
      if (kind === "create") return "The task was created.";
      return kind === "move" ? result.message : "The assignment was saved.";
    });
    attempt.current = { ...draft(), outcome };
  }
  const shown = useCallback(() => {
    attempt.current = undefined;
  }, []);
  return { deny, track, denied, shown };
}

export const TaskRecovery = createContext<ReturnType<typeof useTaskAccess> | null>(null);

export function TaskAccess({ children }: { children: ReactNode }) {
  const access = useTaskAccess();
  return (
    <AccessDenied value={access.deny}>
      <TaskRecovery value={access}>{children}</TaskRecovery>
    </AccessDenied>
  );
}
