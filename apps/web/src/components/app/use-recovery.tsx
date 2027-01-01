import { apiFetch } from "@/lib/api/client";
import { type RefObject, useLayoutEffect, useState, useCallback, useRef } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";

export const CHECK_RECOVERY = "devaxis:check-recovery";

// Keep the draft in its owner component. The account frame destroys that
// component on a mismatch. A signed-out user can still copy their own text.
export function useRecovery(active: boolean, field?: RefObject<HTMLTextAreaElement | null>) {
  const selection = useRef<[number, number] | null>(null);
  const [state, setState] = useState<"hidden" | "failed" | "ready">("hidden");
  const current = useRef<Promise<Response> | null>(null);
  const check = useCallback(
    (
      request = apiFetch("/api/v1/me", { cache: "no-store", signal: AbortSignal.timeout(15000) }),
    ) => {
      current.current = request;
      void request
        .then(async (response) => {
          const account = document.getElementById("page-account")?.dataset.userId;
          if (!account) return;
          if (
            response.status !== 401 &&
            (!response.ok || (await response.clone().json()).data.user.id !== account)
          )
            throw new Error();
          if (current.current === request) setState("ready");
        })
        .catch(() => {
          if (current.current === request) setState("failed");
        });
    },
    [],
  );
  useLayoutEffect(() => {
    if (!active) return;
    function moved(event: FocusEvent) {
      if (
        event.target instanceof HTMLElement &&
        event.target !== field?.current &&
        !event.target.closest("#account-retry")
      )
        selection.current = null;
    }
    function hide() {
      const input = field?.current;
      if (input && !input.hidden && document.activeElement === input)
        selection.current = [input.selectionStart, input.selectionEnd];
      current.current = null;
      flushSync(() => setState("hidden"));
    }
    function refresh(event: Event) {
      hide();
      check((event as CustomEvent<Promise<Response>>).detail);
    }
    function visibility() {
      if (document.hidden) hide();
    }
    check();
    if (field) document.addEventListener("focusin", moved);
    window.addEventListener(CHECK_RECOVERY, refresh);
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      current.current = null;
      selection.current = null;
      document.removeEventListener("focusin", moved);
      window.removeEventListener(CHECK_RECOVERY, refresh);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [active, check, field]);
  useLayoutEffect(() => {
    if (!active || state !== "ready" || !field) return;
    function restore() {
      const input = field?.current;
      if (!input || input.hidden || document.body.hidden || !selection.current) return;
      input.focus({ preventScroll: true });
      input.setSelectionRange(...selection.current);
      selection.current = null;
    }
    restore();
    window.addEventListener("devaxis:page-ready", restore);
    return () => window.removeEventListener("devaxis:page-ready", restore);
  }, [active, state, field]);
  if (!active && state !== "hidden") setState("hidden");
  return {
    show: !active || state === "ready",
    retry: active && state === "failed" && (
      <div>
        <p role="alert">Could not check the account.</p>
        <Button
          type="button"
          onClick={() => {
            setState("hidden");
            check();
          }}
        >
          Try again
        </Button>
      </div>
    ),
  };
}
