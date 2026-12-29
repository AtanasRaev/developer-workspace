import { useContext, useEffectEvent, useLayoutEffect } from "react";
import { AccessDenied } from "./workspace-access";
import { directoryReader } from "./directory-read";
import { SESSION_EXPIRED } from "./session-keep-alive";

const minute = 60_000;

export function useHerdrVisibility(
  userId: string,
  checked: string,
  online: boolean,
  update: () => void,
) {
  const deny = useContext(AccessDenied);
  async function checkAccount(signal: AbortSignal) {
    try {
      const response = await directoryReader(signal, deny)("/api/v1/me");
      const { data } = await response.json();
      if (!signal.aborted && data.user.id !== userId) deny?.("Checking access…");
    } catch {
      // The workspace guard handles a confirmed loss of access.
    }
  }

  const automatic = useEffectEvent(update);
  const verify = useEffectEvent(checkAccount);
  useLayoutEffect(() => {
    const events = new AbortController();
    const options = { signal: events.signal };
    let check: AbortController | undefined;
    function resume() {
      if (document.hidden) return;
      if (Date.now() - Date.parse(checked) >= minute) automatic();
      else {
        check?.abort();
        check = new AbortController();
        void verify(AbortSignal.any([check.signal, AbortSignal.timeout(10000)]));
      }
    }
    const timer = online
      ? window.setInterval(() => {
          if (!document.hidden) automatic();
        }, minute)
      : undefined;
    window.addEventListener("focus", resume, options);
    document.addEventListener("visibilitychange", resume, options);
    window.addEventListener(
      "pagehide",
      () => {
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
      check?.abort();
      window.clearInterval(timer);
    };
  }, [online, checked, deny]);
}
