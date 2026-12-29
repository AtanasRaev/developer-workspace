import { useContext, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { HerdrMonitoring } from "@devws/contracts/herdr-monitoring";
import { AccessDenied } from "./workspace-access";
import { directoryReader } from "./directory-read";
import { SESSION_EXPIRED } from "./session-keep-alive";

type Snapshot = {
  data: HerdrMonitoring;
  linkAgentTypes: Record<string, string>;
  names: Map<string, string | null>;
  restartedAlerts?: string;
};
export type LiveProps = {
  initial: Snapshot;
  read: () => Promise<Snapshot | null | undefined>;
  userId: string;
};
const minute = 60_000;

export function useHerdrRefresh({ initial, read, userId }: LiveProps) {
  const [page, setPage] = useState(initial);
  const [stale, setStale] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const [pending, setPending] = useState(false);
  const deny = useContext(AccessDenied);
  const reading = useRef<Promise<void> | null>(null);
  const changing = useRef(false);
  const online = page.data.devices.some((d) => d.freshness === "online");
  const checked = page.data.checkedAt;

  async function checkAccount(signal: AbortSignal) {
    try {
      const response = await directoryReader(signal, deny)("/api/v1/me");
      const { data } = await response.json();
      if (!signal.aborted && data.user.id !== userId) deny?.("Checking access…");
    } catch {
      // The workspace guard handles a confirmed loss of access.
    }
  }

  async function load(manual: boolean) {
    try {
      const next = await read();
      if (next === null) return deny?.("Checking access…");
      if (!next || next.data.checkedAt < checked) throw new Error();
      const { scrollX, scrollY } = window;
      flushSync(() => {
        setPage(next);
        setStale(false);
      });
      if (!manual && (scrollX !== window.scrollX || scrollY !== window.scrollY))
        window.scrollTo({ left: scrollX, top: scrollY, behavior: "instant" });
    } catch {
      setStale(true);
      await checkAccount(AbortSignal.timeout(10000));
    } finally {
      if (manual) setRefreshCount((n) => n + 1);
      reading.current = null;
    }
  }
  function refresh(manual = true) {
    if (changing.current || reading.current) return;
    reading.current = load(manual);
  }
  async function changeLink(write: () => Promise<void>) {
    if (changing.current) return;
    changing.current = true;
    setPending(true);
    try {
      await reading.current;
      await write();
    } finally {
      changing.current = false;
      refresh();
      await reading.current;
      setPending(false);
    }
  }
  const automatic = useEffectEvent(() => refresh(false));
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
  return { page, stale, pending, refresh, refreshCount, changeLink };
}
