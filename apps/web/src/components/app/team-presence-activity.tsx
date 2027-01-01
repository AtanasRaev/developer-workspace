"use client";

import { apiFetch } from "@/lib/api/client";
import { useContext, useEffect, useRef } from "react";
import { AccessDenied, useWorkspaceDenial } from "./workspace-access";
import { directoryReader } from "./directory-read";
import { openChannel } from "@/lib/account-events";
import { channelName, readActivity, type ActivitySettings } from "./team-sharing";

export function TeamPresenceActivity({
  userId,
  workspaceId,
  membershipVersion,
  shareOnlinePresence,
  shareLastActive,
}: ActivitySettings & { workspaceId: string; userId: string }) {
  const denied = useWorkspaceDenial();
  const deny = useContext(AccessDenied);
  const opened = useRef<string>(null);
  const lastSent = useRef(-Infinity);

  useEffect(() => {
    const base = "/api/v1/workspaces/" + workspaceId + "/";
    const key = channelName(workspaceId, userId);
    const channel = openChannel(key);
    let version = membershipVersion;
    let expired = false;
    let enabled = shareOnlinePresence || shareLastActive;
    let pending: AbortController | undefined;

    function checked(detail: ActivitySettings | null) {
      window.dispatchEvent(new CustomEvent(key + "-checked", { detail }));
    }
    function foreground() {
      return document.visibilityState === "visible" && document.hasFocus();
    }
    async function recordActivity(event?: Event) {
      if (expired || !enabled || pending || (event && !event.isTrusted) || !foreground()) return;
      if (performance.now() - lastSent.current < 5000) return;
      const request = new AbortController();
      pending = request;
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10000)]);
      try {
        // Another tab or device can revoke consent while this page stays open.
        const current = await readActivity(directoryReader(signal, deny), base).catch(() => null);
        if (request.signal.aborted) return;
        checked(current);
        if (!current || signal.aborted || !foreground() || current.membershipVersion !== version)
          return;
        enabled = current.shareOnlinePresence || current.shareLastActive;
        if (!enabled) return;
        lastSent.current = performance.now();
        const response = await apiFetch(base + "presence", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ membershipVersion: version }),
          signal,
          referrerPolicy: "no-referrer",
        });
        if (response.status === 401) expired = true;
        else await denied(response, signal);
      } catch {
        // Without confirmed consent, wait for the next activity.
      } finally {
        if (pending === request) pending = undefined;
      }
    }

    function changed(event: Event) {
      const change = (
        event as CustomEvent<{
          enabled: boolean;
          signal: boolean;
          membershipVersion?: string | null;
        }>
      ).detail;
      enabled = change.enabled;
      // Only Sharing in this document verifies both the account and its new membership.
      const next = change.membershipVersion === undefined ? version : change.membershipVersion;
      if (!enabled || next !== version) {
        version = next;
        pending?.abort();
        pending = undefined;
      }
      if (enabled && change.signal) void recordActivity();
    }
    // A message only requests a consent check on the next trusted activity.
    if (channel)
      channel.onmessage = (event) => {
        if (event.data?.activity) {
          pending?.abort();
          pending = undefined;
          enabled = true;
        }
      };
    window.addEventListener(key, changed);
    // A server refresh replaces the settings without opening another page.
    if (opened.current !== workspaceId) {
      opened.current = workspaceId;
      void recordActivity();
    } else {
      checked({ membershipVersion, shareOnlinePresence, shareLastActive });
    }
    window.addEventListener("pointerdown", recordActivity);
    window.addEventListener("keydown", recordActivity);
    window.addEventListener("wheel", recordActivity, { passive: true });

    return () => {
      pending?.abort();
      channel?.close();
      window.removeEventListener(key, changed);
      window.removeEventListener("pointerdown", recordActivity);
      window.removeEventListener("keydown", recordActivity);
      window.removeEventListener("wheel", recordActivity);
    };
  }, [userId, workspaceId, membershipVersion, shareOnlinePresence, shareLastActive, denied, deny]);

  return null;
}
