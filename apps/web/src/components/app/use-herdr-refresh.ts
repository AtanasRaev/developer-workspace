import { useContext, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { HerdrDeviceItem } from "@devws/contracts/herdr-values";
import { refreshedSnapshot, type Snapshot } from "./herdr-snapshot";
import type { HerdrMonitoring, HerdrMonitoringQuery } from "@devws/contracts/herdr-monitoring";
import { AccessDenied } from "./workspace-access";
import { directoryReader, isId } from "./directory-read";
import { useHerdrVisibility } from "./use-herdr-visibility";
import { readSummary, type Summary } from "./herdr-navigation";

export type LiveProps = {
  initial: Snapshot;
  unread: Summary["unread"];
  workspaceId: string;
  query: HerdrMonitoringQuery;
  userId: string;
};

export function readMonitoring(
  workspaceId: string,
  query: HerdrMonitoringQuery,
  checked: string,
  signal: AbortSignal,
  deny: Parameters<typeof directoryReader>[1],
) {
  const params = new URLSearchParams({ profiles: "true" });
  if (query.deviceId) params.set("deviceId", query.deviceId);
  if (query.olderAlerts) params.set("olderAlerts", query.olderAlerts.join("~"));
  if (query.newerAlerts) params.set("newerAlerts", query.newerAlerts.join("~"));
  const read = directoryReader(signal, deny);
  async function get<T>(path: string) {
    const response = await read(`/api/v1/workspaces/${workspaceId}/${path}`, {
      redirect: "error",
    });
    const body = await response.json();
    if (response.status !== 200 || body.error !== undefined) throw new Error();
    return body.data as T;
  }
  const observations = get<HerdrMonitoring>("herdr-monitoring?" + params).then((data) => {
    if (
      !Number.isFinite(Date.parse(data.checkedAt)) ||
      data.checkedAt < checked ||
      !Array.isArray(data.devices) ||
      !Array.isArray(data.associations) ||
      typeof data.associationsTruncated !== "boolean"
    )
      throw new Error();
    return data;
  });
  const readNames = () => get<Pick<HerdrDeviceItem, "id" | "name">[]>("herdr-devices");
  return { read, observations, readNames };
}

export function useHerdrRefresh({
  initial,
  workspaceId,
  query,
  userId,
  unread: initialUnread,
}: LiveProps) {
  const [unread, setUnread] = useState(initialUnread);
  const [summaryFailed, setSummaryFailed] = useState(false);
  const [page, setPage] = useState(initial);
  const [stale, setStale] = useState(false);
  const [refreshCount, setRefreshCount] = useState(0);
  const [pending, setPending] = useState(false);
  const deny = useContext(AccessDenied);
  const reading = useRef<Promise<void> | null>(null);
  const queued = useRef(false);
  const summaryRequested = useRef(false);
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

  async function load(manual: boolean) {
    try {
      const { read, observations, readNames } = readMonitoring(
        workspaceId,
        query,
        checked,
        AbortSignal.timeout(30000),
        (notice) => {
          if (mounted.current) deny?.(notice);
        },
      );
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
      const [monitoring, devices, summary] = await Promise.allSettled([
        observations,
        names,
        summaryRequested.current ? readSummary(read, workspaceId) : undefined,
      ]);
      // Keep the summary request for the next read if a link change or Refresh interrupts this one.
      if (!mounted.current || changing.current || queued.current) return;
      summaryRequested.current = false;
      if (summary.status === "rejected") {
        setSummaryFailed(true);
        throw new Error();
      }
      if (summary.value) {
        setUnread(summary.value.unread);
        setSummaryFailed(false);
      }
      if (monitoring.status === "rejected" || devices.status === "rejected") throw new Error();
      const data = monitoring.value;
      if (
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
  function refresh(explicit = true, count = explicit) {
    if (!mounted.current || changing.current) return;
    if (count) summaryRequested.current = true;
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
      refresh(true, false);
      await reading.current;
      setPending(false);
    }
  }
  useHerdrVisibility(userId, checked, online, () => refresh(false));
  return {
    page,
    unread,
    stale: stale || summaryFailed,
    pending,
    refresh,
    refreshCount,
    changeLink,
  };
}
