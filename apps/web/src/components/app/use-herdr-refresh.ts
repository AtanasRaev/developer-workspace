import { useContext, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { HerdrDeviceItem } from "@devws/contracts/herdr-values";
import { refreshedSnapshot, type Snapshot } from "./herdr-snapshot";
import type { HerdrMonitoring, HerdrMonitoringQuery } from "@devws/contracts/herdr-monitoring";
import { AccessDenied } from "./workspace-access";
import { directoryReader, isId } from "./directory-read";
import { SESSION_EXPIRED } from "./session-keep-alive";

export type LiveProps = {
  initial: Snapshot;
  workspaceId: string;
  query: HerdrMonitoringQuery;
  userId: string;
};
const minute = 60_000;

export function useHerdrRefresh({ initial, workspaceId, query, userId }: LiveProps) {
  const [page, setPage] = useState(initial);
  const [stale, setStale] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const [pending, setPending] = useState(false);
  const deny = useContext(AccessDenied);
  const reading = useRef<Promise<void> | null>(null);
  const queued = useRef(false);
  const changing = useRef(false);
  const mounted = useRef(true);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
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
      const params = new URLSearchParams({ profiles: "true" });
      if (query.deviceId) params.set("deviceId", query.deviceId);
      if (query.olderAlerts) params.set("olderAlerts", query.olderAlerts.join("~"));
      if (query.newerAlerts) params.set("newerAlerts", query.newerAlerts.join("~"));
      const read = directoryReader(AbortSignal.timeout(30000), (notice) => {
        if (mounted.current) deny?.(notice);
      });
      async function get<T>(path: string) {
        const response = await read(`/api/v1/workspaces/${workspaceId}/${path}`, {
          redirect: "error",
        });
        const body = await response.json();
        if (response.status !== 200 || body.error !== undefined) throw new Error();
        return body.data as T;
      }
      const observations = get<HerdrMonitoring>("herdr-monitoring?" + params);
      const readNames = () => get<Pick<HerdrDeviceItem, "id" | "name">[]>("herdr-devices");
      const names = manual
        ? readNames()
        : observations.then(({ devices }) => {
            const unknown = devices
              .slice(0, query.deviceLimit)
              .some(({ id }) => !page.names.has(id));
            if (unknown) return readNames();
            return Array.from(page.names, ([id, name]) => ({ id, name }));
          });
      // A second request can report loss of access even if the first one fails.
      const [monitoring, devices] = await Promise.allSettled([observations, names]);
      if (!mounted.current || changing.current || queued.current) return;
      if (monitoring.status === "rejected" || devices.status === "rejected") throw new Error();
      const data = monitoring.value;
      if (
        !Number.isFinite(Date.parse(data.checkedAt)) ||
        data.checkedAt < checked ||
        !Array.isArray(data.devices) ||
        !Array.isArray(data.associations) ||
        typeof data.associationsTruncated !== "boolean" ||
        !Array.isArray(devices.value) ||
        devices.value.some(
          ({ id, name }) => !isId(id) || (name !== null && typeof name !== "string"),
        )
      )
        throw new Error();
      const next = refreshedSnapshot(page, data, devices.value, query.deviceLimit);
      const { scrollX, scrollY } = window;
      const focused = document.activeElement;
      flushSync(() => {
        setPage(next);
        setStale(false);
      });
      if (!manual && focused?.matches("[data-remove-link]") && !focused.isConnected)
        document.getElementById("herdr-associations")?.focus({ preventScroll: true });
      if (!manual && (scrollX !== window.scrollX || scrollY !== window.scrollY))
        window.scrollTo({ left: scrollX, top: scrollY, behavior: "instant" });
    } catch {
      setStale(true);
    } finally {
      reading.current = null;
      if (queued.current) {
        queued.current = false;
        if (mounted.current && !changing.current) reading.current = load(true);
      }
    }
  }
  function refresh(explicit = true) {
    if (!mounted.current || changing.current) return;
    if (explicit) setRefreshCount((n) => n + 1);
    // A request in flight can already have an old name response.
    if (!reading.current) reading.current = load(explicit);
    else if (explicit) queued.current = true;
  }
  async function changeLink(write: () => Promise<void>) {
    if (changing.current) return;
    changing.current = true;
    setPending(true);
    try {
      await reading.current;
      if (mounted.current) await write();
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
