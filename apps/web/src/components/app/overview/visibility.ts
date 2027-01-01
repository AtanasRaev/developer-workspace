"use client";

import { useContext, useEffectEvent, useLayoutEffect, useRef } from "react";
import { CHECK_RECOVERY } from "../use-recovery";
import { AccessDenied } from "@/components/app/workspace-access";
import { reloadOnRestore, SESSION_EXPIRED } from "@/components/app/session-keep-alive";
export function useProjectVisibility(
  check: (signal: AbortSignal, returning: boolean) => Promise<void>,
  mode: "guard" | "overview" | "idle" | "editing" = "guard",
) {
  const deny = useContext(AccessDenied);
  const guard = mode === "guard";
  const overview = mode === "overview";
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
    let pending = false;
    function resume() {
      if (!overview) return read(true);
      if (pending || document.hidden) return;
      pending = true;
      queueMicrotask(() => {
        pending = false;
        if (!events.signal.aborted) read(true);
      });
    }
    if (overview) {
      let latest: Promise<Response>;
      window.addEventListener(
        CHECK_RECOVERY,
        (event) => {
          const request = (event as CustomEvent<Promise<Response>>).detail;
          latest = request;
          void request.then(
            (response) => {
              if (!events.signal.aborted && latest === request && response.status === 401)
                deny?.("You are signed out. Sign in again.");
            },
            () => {},
          );
        },
        options,
      );
    }
    if (overview || (guard && history.state?.workspaceAccessReloaded)) resume();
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
    window.addEventListener("pageshow", reloadOnRestore, options);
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
  }, [guard, deny, overview]);
  return cancel;
}
