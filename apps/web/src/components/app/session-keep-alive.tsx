"use client";

import { CHECK_RECOVERY } from "./use-recovery";
import { openChannel, sessionChanged } from "@/lib/account-events";
import { flushSync } from "react-dom";
import {
  ACCOUNT_CHANGED,
  leaveAccount,
  guardNavigation,
  checkOnReturn,
  returnCheck,
  apiFetch,
} from "@/lib/api/client";
import { useRouter, usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { clearPrivatePage } from "./workspace-access";

// Some views already require a new document on restore. Let the frame
// check the account first, before a form can ask about unsaved text.
const reloads = new WeakMap<PageTransitionEvent, () => void>();
export function reloadOnRestore(event: PageTransitionEvent, reload = () => location.reload()) {
  if (event.persisted) reloads.set(event, reload);
}

// The account belongs to the document, even when Next reuses this layout.
export function AccountMarker({
  userId,
  renderId,
  children,
}: {
  userId: string;
  renderId: string;
  children: ReactNode;
}) {
  const [account] = useState(userId);
  const [denied, setDenied] = useState(false);
  const [waiting, setWaiting] = useState<{ id: string; target: string }>();
  const router = useRouter();
  const path = usePathname();
  const changed = denied || account !== userId;
  useLayoutEffect(() => {
    if (changed) {
      sessionChanged();
      clearPrivatePage(true, true);
    }
  }, [changed]);

  useLayoutEffect(() => {
    if (changed) return;
    const deny = () => {
      leaveAccount();
      flushSync(() => setDenied(true));
    };
    const restore = guardNavigation(account, deny);
    const channel = openChannel();
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    let last: Promise<Response> | undefined;
    function check() {
      // Existing page handlers decide what to do on expiry or network failure.
      const request = checkOnReturn();
      last = request;
      window.dispatchEvent(new CustomEvent(CHECK_RECOVERY, { detail: request }));
      void request.catch(() => {});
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
      else checkOnReturn(last);
      paired = event.type;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        paired = "";
      });
    }
    window.addEventListener(
      "pageshow",
      (event) => {
        if (event.persisted) resume(event);
      },
      options,
    );
    window.addEventListener(
      "pagehide",
      () => {
        paired = "";
      },
      options,
    );
    if (channel) channel.onmessage = check;
    window.addEventListener(ACCOUNT_CHANGED, deny, options);
    window.addEventListener("focus", resume, options);
    window.addEventListener("visibilitychange", resume, options);
    return () => {
      events.abort();
      cancelAnimationFrame(frame);
      channel?.close();
      restore();
    };
  }, [account, changed]);

  useLayoutEffect(() => {
    if (changed) return;
    const events = new AbortController();
    const options = { capture: true, signal: events.signal };
    function hide() {
      document.body.hidden = true;
    }
    window.addEventListener("pagehide", hide, options);
    window.addEventListener(
      "pageshow",
      (event) => {
        if (!event.persisted) return;
        hide();
        const account = returnCheck();
        // Wait for the view's pageshow handlers to select the restore method.
        window.setTimeout(async () => {
          const reload = reloads.get(event);
          if (reload) await account?.catch(() => {});
          if (events.signal.aborted) return;
          if (reload) reload();
          else router.refresh();
        }, 0);
      },
      options,
    );
    function traverse(url: string) {
      hide();

      setWaiting({ id: renderId, target: new URL(url).pathname });
    }
    if (window.navigation) {
      window.navigation.addEventListener(
        "navigate",
        (event) => {
          if (event.navigationType === "traverse" && event.destination.sameDocument)
            traverse(event.destination.url);
        },
        options,
      );
    } else window.addEventListener("popstate", () => traverse(location.href), options);
    return () => events.abort();
  }, [renderId, router, changed]);
  useLayoutEffect(() => {
    document.body.hidden = false;
    window.dispatchEvent(new Event(PAGE_READY));
    return () => {
      document.body.hidden = false;
    };
  }, [renderId]);
  useEffect(() => {
    if (waiting?.id !== renderId || waiting.target !== path) return;
    // Keep the title available while Next replaces its metadata. Otherwise the
    // route announcer can read the first heading (a private record name).
    const title = document.createElement("title");
    title.textContent = document.title;
    if (title.textContent) document.head.append(title);
    router.refresh();
    return () => {
      requestAnimationFrame(() => title.remove());
    };
  }, [waiting, renderId, path, router]);
  if (changed) return null;
  return (
    <>
      <span hidden id="page-account" data-user-id={account} />
      {children}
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
