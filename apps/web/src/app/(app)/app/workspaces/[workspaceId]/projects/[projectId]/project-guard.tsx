"use client";

import { useContext, useEffectEvent, useLayoutEffect } from "react";
import { AccessDenied } from "@/components/app/workspace-access";
import { SESSION_EXPIRED } from "@/components/app/session-keep-alive";
import { useWorkAccess, type WorkAccess } from "@/components/app/work-history/work-access";

// Render each SVG as one client component. A streamed SVG fragment needs an inline style.
export { Icon } from "@/components/ui/icon";
export { ProjectMark } from "@/components/ui/project-mark";

export function useProjectVisibility(
  check: (signal: AbortSignal) => Promise<void>,
  active = false,
) {
  const deny = useContext(AccessDenied);
  const verify = useEffectEvent(check);
  useLayoutEffect(() => {
    const events = new AbortController();
    const options = { signal: events.signal };
    let request: AbortController | undefined;
    function resume() {
      if (document.hidden || request) return;
      request = new AbortController();
      void verify(AbortSignal.any([request.signal, AbortSignal.timeout(30000)])).finally(() => {
        request = undefined;
      });
    }
    const timer = window.setInterval(resume, active ? 5000 : 60000);
    window.addEventListener("focus", resume, options);
    document.addEventListener("visibilitychange", resume, options);
    window.addEventListener(
      "pagehide",
      () => {
        request?.abort();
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
      request?.abort();
      window.clearInterval(timer);
    };
  }, [active, deny]);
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
  useLayoutEffect(() => {
    // The server rendered a different role. A later removal is a new access loss.
    const state = history.state;
    if (state?.projectRole !== access.role) {
      history.replaceState(
        {
          ...state,
          projectRole: access.role,
          workspaceAccessReloaded: state?.projectRole ? false : state?.workspaceAccessReloaded,
        },
        "",
      );
    }
  }, [access.role]);
  useProjectVisibility(async (signal) => {
    try {
      await checkAccess(signal);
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
