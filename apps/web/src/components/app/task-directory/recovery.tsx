"use client";

import { apiFetch } from "@/lib/api/client";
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
import { flushSync } from "react-dom";
import { isId } from "../directory-read";
import { Button } from "@/components/ui/button";
import { AccessDenied } from "../workspace-access";
import { SESSION_EXPIRED } from "../session-keep-alive";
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

function captureDraft() {
  let text = draft();
  if (!text?.title && !text?.description) return;
  return {
    read: () => text,
    discard() {
      text = undefined;
    },
  };
}

async function canRecover(userId: string | undefined, signal: AbortSignal) {
  const response = await apiFetch("/api/v1/me", { cache: "no-store", signal });
  if (response.status === 401) {
    const body = await response.json().catch(() => null);
    return body?.error?.details?.[0]?.code !== "account_changed";
  }
  if (!response.ok) throw new Error();
  const id = (await response.json()).data.user.id;
  if (!isId(id) || !userId) throw new Error();
  return id === userId;
}

function stayOnPanel(event: Event) {
  event.preventDefault();
}

function Recovery({
  signedOut,
  saved,
  userId,
  outcome,
}: {
  signedOut: boolean;
  saved: ReturnType<typeof captureDraft>;
  userId: string | undefined;
  outcome?: Promise<string>;
}) {
  const [text, setText] = useState<ReturnType<typeof draft>>();
  const [failed, setFailed] = useState(false);
  const [changed, setChanged] = useState(false);
  const { title, description } = text ?? {};
  const request = useRef<AbortController | null>(null);
  const check = useCallback(() => {
    request.current?.abort();
    if (!saved?.read()) return;
    const controller = new AbortController();
    request.current = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    void canRecover(userId, signal)
      .then((allowed) => {
        signal.throwIfAborted();
        if (allowed) setText(saved.read());
        else {
          saved.discard();
          setChanged(true);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
  }, [saved, userId]);

  useLayoutEffect(() => {
    function hide() {
      request.current?.abort();
      flushSync(() => {
        setText(undefined);
        setFailed(false);
      });
    }
    function refresh() {
      hide();
      if (!document.hidden) check();
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted) refresh();
    }
    check();
    window.addEventListener("focus", refresh);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", restore);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      request.current?.abort();
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", restore);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [check]);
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
        {changed
          ? "Your account changed."
          : signedOut
            ? "You are signed out. Sign in again."
            : "Your workspace access changed."}
      </h1>
      {!changed && outcome && <p role="status">{message}</p>}
      {failed && (
        <div>
          <p role="alert">Could not check the account.</p>
          <Button
            onClick={() => {
              setFailed(false);
              check();
            }}
          >
            Try again
          </Button>
        </div>
      )}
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
  const draftOwner = useRef<string>(undefined);
  const deny = useCallback(
    (source: string | Event) => {
      if (denied.current) return;
      const saved = captureDraft();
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
            userId={draftOwner.current}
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
  function opened(userId: string) {
    shown();
    draftOwner.current = userId;
  }
  return { deny, track, denied, shown, opened };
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
