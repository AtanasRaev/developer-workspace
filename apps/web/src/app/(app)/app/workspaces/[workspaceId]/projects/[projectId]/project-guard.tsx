"use client";

import { useContext, useEffectEvent, useLayoutEffect, useRef } from "react";
import { AccessDenied } from "@/components/app/workspace-access";
import { SESSION_EXPIRED } from "@/components/app/session-keep-alive";
import { useWorkAccess, type WorkAccess } from "@/components/app/work-history/work-access";

// Render each SVG as one client component. A streamed SVG fragment needs an inline style.
export { Icon } from "@/components/ui/icon";
export { ProjectMark } from "@/components/ui/project-mark";

export function useProjectVisibility(
  check: (signal: AbortSignal, returning: boolean) => Promise<void>,
  mode: "guard" | "idle" | "editing" = "guard",
) {
  const deny = useContext(AccessDenied);
  const guard = mode === "guard";
  const request = useRef<AbortController | null>(null);
  function cancel() {
    request.current?.abort();
    request.current = null;
  }
  const read = useEffectEvent((returning: boolean) => {
    if (document.hidden || (!returning && request.current)) return;
    cancel();
    const next = new AbortController();
    request.current = next;
    void check(AbortSignal.any([next.signal, AbortSignal.timeout(30000)]), returning).finally(
      () => {
        if (request.current === next) cancel();
      },
    );
  });
  useLayoutEffect(() => {
    const timer = window.setInterval(() => read(false), mode === "editing" ? 5000 : 60000);
    return () => window.clearInterval(timer);
  }, [mode]);
  useLayoutEffect(() => {
    const events = new AbortController();
    const options = { signal: events.signal };
    function resume() {
      read(true);
    }
    if (guard && history.state?.workspaceAccessReloaded) resume();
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
    };
  }, [guard, deny]);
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
