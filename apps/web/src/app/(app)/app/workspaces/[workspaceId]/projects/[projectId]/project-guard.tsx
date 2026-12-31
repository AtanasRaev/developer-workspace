"use client";

import { useContext, useEffectEvent, useLayoutEffect, useRef } from "react";
import { AccessDenied } from "@/components/app/workspace-access";
import { SESSION_EXPIRED } from "@/components/app/session-keep-alive";
import { useWorkAccess, type WorkAccess } from "@/components/app/work-history/work-access";

// Render each SVG as one client component. A streamed SVG fragment needs an inline style.
export { Icon } from "@/components/ui/icon";
export { ProjectMark } from "@/components/ui/project-mark";

export function useProjectVisibility(
  check: (signal: AbortSignal) => Promise<void>,
  mode: "guard" | "idle" | "editing" = "guard",
) {
  const deny = useContext(AccessDenied);
  const verify = useEffectEvent(check);
  const request = useRef<AbortController | null>(null);
  function cancel() {
    request.current?.abort();
    request.current = null;
  }
  useLayoutEffect(() => {
    const events = new AbortController();
    const options = { signal: events.signal };
    function read() {
      cancel();
      const next = new AbortController();
      request.current = next;
      void verify(AbortSignal.any([next.signal, AbortSignal.timeout(30000)])).finally(() => {
        if (request.current === next) cancel();
      });
    }
    function resume() {
      if (!document.hidden) read();
    }
    if (mode === "guard" && history.state?.workspaceAccessReloaded) read();
    const timer = window.setInterval(
      () => {
        if (!request.current) resume();
      },
      mode === "editing" ? 5000 : 60000,
    );
    window.addEventListener("focus", resume, options);
    document.addEventListener("visibilitychange", resume, options);
    window.addEventListener(
      "pagehide",
      () => {
        cancel();
        document.body.hidden = true;
      },
      options,
    );
    window.addEventListener(
      "pageshow",
      (event) => {
        if (event.persisted) location.reload();
      },
      options,
    );
    window.addEventListener(
      SESSION_EXPIRED,
      (event) => {
        event.preventDefault();
        deny?.("You are signed out. Sign in again.");
      },
      options,
    );
    return () => {
      events.abort();
      cancel();
      window.clearInterval(timer);
    };
  }, [mode, deny]);
  return cancel;
}

const bookmarks = new Set([
  "#client",
  "#current-hourly-rate",
  "#project-budget",
  "#repository-links",
  "#terminal-tokens",
]);

export function ProjectGuard({ access, settings }: { access: WorkAccess; settings?: string }) {
  const checkAccess = useWorkAccess(access);
  useProjectVisibility(async (signal) => {
    try {
      await checkAccess(signal);
      if (!signal.aborted && history.state?.workspaceAccessReloaded)
        history.replaceState({ ...history.state, workspaceAccessReloaded: false }, "");
    } catch {
      // Only a confirmed access change can replace the timer view.
    }
  });
  useLayoutEffect(() => {
    if (!settings) return;
    function follow() {
      if (bookmarks.has(location.hash)) location.replace(settings + location.hash);
    }
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [settings]);
  return null;
}
