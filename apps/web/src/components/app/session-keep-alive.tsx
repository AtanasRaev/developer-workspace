"use client";

import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { CHECK_RECOVERY } from "./use-recovery";
import { openChannel, sessionChanged } from "@/lib/account-events";
import { createPortal, flushSync } from "react-dom";
import {
  ACCOUNT_CHANGED,
  guardNavigation,
  checkOnReturn,
  withReturnCheck,
  apiFetch,
} from "@/lib/api/client";
import { useRouter } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { clearPrivatePage } from "./workspace-access";

// Some views already require a new document on restore. Let the frame
// check the account first, before a form can ask about unsaved text.
const reloads = new WeakMap<PageTransitionEvent, () => void>();
export function reloadOnRestore(
  event: PageTransitionEvent,
  reload = () => changeDocument("reload"),
) {
  if (event.persisted) reloads.set(event, reload);
}

export const ExpiredSession = createContext(false);

export function SignedIn({ children, fallback }: { children: ReactNode; fallback?: ReactNode }) {
  return useContext(ExpiredSession) ? fallback : children;
}

// The account belongs to the document, even when Next reuses this layout.
export function AccountMarker({ userId, children }: { userId: string; children: ReactNode }) {
  const [account] = useState(userId);
  const [expired, setExpired] = useState(false);
  const [signedOut, setSignedOut] = useState(false);
  const [denied, setDenied] = useState(false);
  const [retry, setRetry] = useState<() => void>();
  const changed = denied || account !== userId;
  useLayoutEffect(() => {
    if (changed) {
      sessionChanged();
      clearPrivatePage(true, true);
    }
  }, [changed]);

  useLayoutEffect(() => {
    if (changed || signedOut) return;
    const deny = () => flushSync(() => setDenied(true));
    const restore = guardNavigation(account, deny);
    const channel = openChannel();
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    let last: Promise<Response> | undefined;
    let restored: PageTransitionEvent | undefined;
    let focused: HTMLElement | null = null;
    function hide() {
      if (!restored && !document.body.hidden && document.activeElement instanceof HTMLElement)
        focused = document.activeElement;
      document.body.hidden = true;
    }
    function show() {
      flushSync(() => setRetry(undefined));
      document.body.hidden = false;
      if (focused?.isConnected) focused.focus({ preventScroll: true });
      focused = null;
      window.dispatchEvent(new Event(PAGE_READY));
    }
    async function reveal(request: Promise<Response>, event: PageTransitionEvent) {
      const current = () => !events.signal.aborted && request === last && restored === event;
      try {
        const response = await request;
        if (!current()) return;
        if (response.status === 401) return deny();
        if (!response.ok) throw new Error();
        const id = (await response.clone().json()).data.user.id;
        if (!current()) return;
        if (!id) throw new Error();
        if (id !== account) return deny();
      } catch {
        if (current()) {
          flushSync(() => setRetry(() => () => check()));
          document.body.hidden = false;
          document.querySelector<HTMLButtonElement>("#account-retry button")?.focus();
        }
        return;
      }
      restored = undefined;
      const reload = reloads.get(event);
      if (!reload) return show();
      // A person with unsaved edits can cancel the reload and stay here.
      window.addEventListener(
        "beforeunload",
        (event) => {
          if (event.defaultPrevented) show();
        },
        { once: true, signal: events.signal },
      );
      reload();
    }
    function check(message = false) {
      const request = checkOnReturn();
      last = request;
      window.dispatchEvent(new CustomEvent(CHECK_RECOVERY, { detail: request }));
      if (restored) void reveal(request, restored);
      else if (message) {
        void request.then(
          (response) => {
            if (events.signal.aborted || request !== last || response.status !== 401) return;
            // A recovery panel can use this same answer when it mounts.
            if (!withReturnCheck(request, shouldRedirectOnExpiry)) return;
            flushSync(() => setSignedOut(true));
            clearPrivatePage(false);
            changeDocument("replace", "/sign-in");
          },
          () => {},
        );
      }
      // Ordinary returns leave expiry and network errors to the current view.
      else void request.catch(() => {});
    }
    let paired = "";
    let frame = 0;
    function resume(event: Event) {
      if (event.type === "focus" && event.target !== window) return;
      if (document.hidden && event.type !== "pageshow") {
        paired = "";
        return;
      }
      if (!paired || paired === event.type) check();
      else {
        const request = checkOnReturn(last);
        if (event === restored) void reveal(request, restored);
      }
      paired = event.type;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        paired = "";
      });
    }
    window.addEventListener(
      "pageshow",
      (event) => {
        if (!event.persisted) return;
        hide();
        restored = event;
        resume(event);
      },
      options,
    );
    window.addEventListener(
      "pagehide",
      () => {
        hide();
        restored = undefined;
        paired = "";
      },
      options,
    );
    if (channel) channel.onmessage = () => check(true);
    window.addEventListener(ACCOUNT_CHANGED, deny, options);
    window.addEventListener(
      SESSION_EXPIRED,
      (event) => {
        // Wait for all views to handle the event. Keep checking the account during recovery.
        queueMicrotask(() => {
          if (!event.defaultPrevented || events.signal.aborted) return;
          clearPrivatePage(false);
          setExpired(true);
        });
      },
      options,
    );
    window.addEventListener("focus", resume, options);
    window.addEventListener("visibilitychange", resume, options);
    return () => {
      events.abort();
      cancelAnimationFrame(frame);
      channel?.close();
      document.body.hidden = false;
      restore();
    };
  }, [account, changed, signedOut]);

  if (changed || signedOut) return null;
  return (
    <>
      <span hidden id="page-account" data-user-id={account} />
      <ExpiredSession value={expired}>{children}</ExpiredSession>
      {retry &&
        createPortal(
          <dialog
            id="account-retry"
            ref={(dialog) => {
              dialog?.showModal();
            }}
            aria-labelledby="account-error"
            onCancel={(event) => event.preventDefault()}
          >
            <p id="account-error">Could not check the account.</p>
            <Button onClick={retry}>Try again</Button>
          </dialog>,
          document.body,
        )}
    </>
  );
}

export const PAGE_READY = "devaxis:page-ready";
export const SESSION_EXPIRED = "devaxis:session-expired";

// Security can keep a confirmed password change on screen with a sign-in link.
export function shouldRedirectOnExpiry() {
  return window.dispatchEvent(new Event(SESSION_EXPIRED, { cancelable: true }));
}

/**
 * Keeps the session sliding. Server components read the session without a refresh, so this
 * component calls `GET /api/v1/me` once after the page loads. That route refreshes the session
 * when `updateAge` has passed and sends the new cookie. By default, on 401 the browser goes to `/sign-in`.
 * It renders nothing.
 */
export function SessionKeepAlive() {
  const router = useRouter();
  useEffect(() => {
    const controller = new AbortController();
    apiFetch("/api/v1/me", {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.status === 401 && shouldRedirectOnExpiry()) {
          router.replace("/sign-in");
        }
        // Read the small body to its end, so that the request finishes and frees its connection.
        // A request with an unread body stays open until the page closes.
        await response.arrayBuffer();
      })
      .catch(() => {
        // A network error or an abort changes nothing. The next page load tries again.
      });
    return () => controller.abort();
  }, [router]);
  return null;
}
