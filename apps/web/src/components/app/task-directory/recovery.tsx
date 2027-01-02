"use client";

import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { useRecovery } from "../use-recovery";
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

import { Icon } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { AccessDenied } from "../workspace-access";
import { ExpiredSession, SESSION_EXPIRED } from "../session-keep-alive";
import { recoveryMessage, repeatMessage, type Write, type writeTask } from "./change";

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
  signedOut: initiallySignedOut,
  saved,
  outcome,
}: {
  signedOut: boolean;
  saved: ReturnType<typeof draft>;
  outcome?: Promise<string>;
}) {
  const expired = useContext(ExpiredSession);
  const signedOut = initiallySignedOut || expired;
  const { show, retry } = useRecovery(!!saved);
  const { title, description } = (show && saved) || {};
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
      {signedOut && (
        <span className="flex items-center gap-2 text-xl font-semibold">
          <Icon name="logo" className="size-8 text-primary" />
          DevAxis
        </span>
      )}
      <h1
        key={String(signedOut)}
        className="text-lg font-semibold"
        tabIndex={-1}
        ref={focusHeading}
      >
        {signedOut ? "You are signed out. Sign in again." : "Your workspace access changed."}
      </h1>
      {outcome && <p role="status">{message}</p>}
      {retry}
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
      <Button className="justify-self-start" onClick={() => changeDocument("reload")}>
        Reload page
      </Button>
      {signedOut && (
        <a className="w-fit underline" href="/sign-in">
          Sign in
        </a>
      )}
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
      const fields = draft();
      const saved = fields?.title || fields?.description ? fields : undefined;
      const outcome = attempt.current;
      const recover = saved || outcome;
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
            saved={saved}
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
      return recoveryMessage(kind, result);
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
