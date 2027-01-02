"use client";

import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import { useLayoutEffect } from "react";
import { useProjectVisibility } from "@/components/app/overview/visibility";
export { useProjectVisibility };

import { useWorkAccess, type WorkAccess } from "@/components/app/work-history/work-access";

// Render each SVG as one client component. A streamed SVG fragment needs an inline style.
export { Icon } from "@/components/ui/icon";
export { ProjectMark } from "@/components/ui/project-mark";

export function useProjectGuard(access: WorkAccess) {
  const checkAccess = useWorkAccess(access);
  return async (signal: AbortSignal) => {
    let zone: string | null = null;
    await checkAccess(signal, (value) => {
      zone = value;
    });
    signal.throwIfAborted();
    if (history.state?.workspaceAccessReloaded)
      history.replaceState({ ...history.state, workspaceAccessReloaded: false }, "");
    return zone;
  };
}

export function ProjectGuard({ access }: { access: WorkAccess }) {
  const check = useProjectGuard(access);
  useProjectVisibility(async (signal) => {
    try {
      await check(signal);
    } catch {
      // Only a confirmed access change can replace the timer view.
    }
  });
  return null;
}

const bookmarks = new Set([
  "#client",
  "#current-hourly-rate",
  "#project-budget",
  "#repository-links",
  "#terminal-tokens",
]);

export function hasSettingsBookmark() {
  return bookmarks.has(location.hash);
}

export function SettingsBookmark({ settings }: { settings: string }) {
  useLayoutEffect(() => {
    if (!settings) return;
    function follow() {
      if (hasSettingsBookmark()) changeDocument("replace", settings + location.hash);
    }
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [settings]);
  return null;
}
