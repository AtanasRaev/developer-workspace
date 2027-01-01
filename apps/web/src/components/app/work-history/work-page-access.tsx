"use client";
import { useEffectEvent, useLayoutEffect, useRef } from "react";
import { useWorkAccess, type WorkAccess } from "./work-access";
import { reloadOnRestore } from "../session-keep-alive";
import { useLeaveWarning } from "./use-leave-warning";

export function useWorkPage(access: WorkAccess, edited: boolean) {
  const request = useRef<AbortController | null>(null);
  const checkAccess = useWorkAccess(access);
  const reload = useLeaveWarning(edited);
  const verify = useEffectEvent(async (signal: AbortSignal) => {
    try {
      await checkAccess(signal);
    } catch {
      // The workspace guard handles loss of access. A network error must keep the draft.
    }
  });
  useLayoutEffect(() => {
    let check: AbortController | undefined;
    function focus() {
      if (document.hidden) return;
      check?.abort();
      check = new AbortController();
      void verify(AbortSignal.any([check.signal, AbortSignal.timeout(30000)]));
    }
    function restore(event: PageTransitionEvent) {
      reloadOnRestore(event, reload);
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
