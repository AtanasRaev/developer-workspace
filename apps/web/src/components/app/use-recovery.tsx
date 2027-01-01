import { apiFetch } from "@/lib/api/client";
import { useLayoutEffect, useState, useCallback, useRef } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";

export const CHECK_RECOVERY = "devaxis:check-recovery";

// Keep the draft in its owner component. The account frame destroys that
// component on a mismatch. A signed-out user can still copy their own text.
export function useRecovery(active: boolean) {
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
    function hide() {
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
    window.addEventListener(CHECK_RECOVERY, refresh);
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      current.current = null;
      window.removeEventListener(CHECK_RECOVERY, refresh);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [active, check]);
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
