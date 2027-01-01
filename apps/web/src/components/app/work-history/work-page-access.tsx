"use client";
import { apiFetch } from "@/lib/api/client";
import { AccessDenied } from "../workspace-access";
import { useContext, useEffectEvent, useLayoutEffect, useRef } from "react";
import { useWorkAccess, type WorkAccess } from "./work-access";
import { reloadOnRestore } from "../session-keep-alive";
import { useLeaveWarning } from "./use-leave-warning";

export function useWorkPage(
  access: WorkAccess,
  edited: boolean,
  keepPage = false,
  unknown = false,
) {
  const request = useRef<AbortController | null>(null);
  const checkAccess = useWorkAccess(access);
  const reload = useLeaveWarning(edited, undefined, unknown);
  const verify = useEffectEvent(async (signal: AbortSignal) => {
    try {
      await checkAccess(signal);
    } catch {
      // The workspace guard handles loss of access. A network error must keep the draft.
    }
  });
  const preserve = useEffectEvent(() => keepPage);
  useLayoutEffect(() => {
    let check: AbortController | undefined;
    function focus() {
      if (document.hidden) return;
      check?.abort();
      check = new AbortController();
      void verify(AbortSignal.any([check.signal, AbortSignal.timeout(30000)]));
    }
    function restore(event: PageTransitionEvent) {
      if (event.persisted && preserve()) focus();
      else reloadOnRestore(event, reload);
    }
    function leave() {
      request.current?.abort();
      check?.abort();
    }
    window.addEventListener("focus", focus);
    document.addEventListener("visibilitychange", focus);
    window.addEventListener("pageshow", restore);
    window.addEventListener("pagehide", leave);
    return () => {
      leave();
      window.removeEventListener("focus", focus);
      document.removeEventListener("visibilitychange", focus);
      window.removeEventListener("pageshow", restore);
      window.removeEventListener("pagehide", leave);
    };
  }, [reload]);
  return { checkAccess, request, reload };
}

export function WorkPageAccess({ access }: { access: WorkAccess }) {
  useWorkPage(access, false);
  return null;
}

// Next reuses the server props when it restores a page from its router cache.
const seen = new WeakSet<WorkAccess>();

export function CheckOnHistory({
  access,
  projectId,
  archived,
}: {
  access: WorkAccess;
  projectId?: string;
  archived?: boolean;
}) {
  const deny = useContext(AccessDenied);
  const checkAccess = useWorkAccess(access);
  const verify = useEffectEvent(async (signal: AbortSignal) => {
    await checkAccess(signal);
    // Archived projects still allow invoice access.
    if (!projectId) return;
    const response = await apiFetch(
      "/api/v1/workspaces/" + access.workspaceId + "/projects/" + projectId,
      { cache: "no-store", signal },
    );
    const changed = response.ok && !!(await response.json()).data.archivedAt !== archived;
    if (signal.aborted) return;
    if (response.status === 401) deny?.("You are signed out. Sign in again.");
    else if (response.status === 403 || response.status === 404 || changed)
      deny?.("Checking access…");
  });
  useLayoutEffect(() => {
    if (!seen.has(access)) {
      seen.add(access);
      return;
    }
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    // A failed connection leaves the current page available.
    void verify(signal).catch(() => {});
    return () => controller.abort();
  }, [access]);
  return null;
}
