"use client";

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { AccessDenied } from "../workspace-access";
import { SESSION_EXPIRED } from "../session-keep-alive";
import { repeatMessage, type Write, type writeTask } from "./change";

function focusHeading(node: HTMLHeadingElement | null) {
  node?.focus();
}

function draft() {
  const title = document.querySelector<HTMLInputElement>("dialog[open] #task-title");
  if (!title) return;
  return {
    title: title.value,
    description:
      document.querySelector<HTMLTextAreaElement>("dialog[open] #task-description")?.value ?? "",
  };
}

function stayOnPanel(event: Event) {
  event.preventDefault();
}

function Recovery({
  signedOut,
  text,
  outcome,
}: {
  signedOut: boolean;
  text: ReturnType<typeof draft>;
  outcome?: Promise<string>;
}) {
  const { title, description } = text ?? {};
  // The panel replaces TaskAccess and its session listener.
  useLayoutEffect(() => {
    window.addEventListener(SESSION_EXPIRED, stayOnPanel);
    return () => window.removeEventListener(SESSION_EXPIRED, stayOnPanel);
  }, []);
  const [message, setMessage] = useState(outcome ? "Saving…" : "");
  useEffect(() => {
    void outcome?.then(setMessage);
  }, [outcome]);
  return (
    <main
      id="main-content"
      className="mx-auto mt-8 grid max-w-lg gap-4 rounded-xl border bg-card p-5 wrap-anywhere shadow-sm"
    >
      <h1 className="text-lg font-semibold" tabIndex={-1} ref={focusHeading}>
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
  const attempt = useRef<Promise<string> | undefined>(undefined);
  const denied = useRef(false);
  const deny = useCallback(
    (source: string | Event) => {
      if (denied.current) return;
      const text = draft();
      const outcome = attempt.current;
      const recover = text?.title || text?.description || outcome;
      if (typeof source !== "string") {
        if (!recover) return;
        source.preventDefault();
      }
      denied.current = true;
      const notice = typeof source === "string" ? source : "You are signed out. Sign in again.";
      clear?.(
        notice,
        recover ? (
          <Recovery
            text={text}
            outcome={outcome}
            signedOut={notice.startsWith("You are signed out")}
          />
        ) : undefined,
      );
    },
    [clear],
  );

  useEffect(() => {
    window.addEventListener(SESSION_EXPIRED, deny);
    return () => window.removeEventListener(SESSION_EXPIRED, deny);
  }, [deny]);

  function track(kind: Write["kind"], response: ReturnType<typeof writeTask>, retry: boolean) {
    // The frame can disappear before the write finishes. Keep only a safe result.
    attempt.current = response.then((result) => {
      if (retry) return repeatMessage(result);
      if (result.kind === "unknown") return "We could not confirm the change.";
      if (result.kind !== "confirmed") return "The change was refused.";
      if (kind === "create") return "The task was created.";
      return kind === "move" ? result.message : "The assignment was saved.";
    });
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
