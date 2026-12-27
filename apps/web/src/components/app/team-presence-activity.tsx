"use client";

import { useEffect, useRef } from "react";
import { useWorkspaceDenial } from "./workspace-access";

const minimumActivityIntervalMs = 5_000;

export function TeamPresenceActivity({
  workspaceId,
  membershipVersion,
}: {
  workspaceId: string;
  membershipVersion: string | null;
}) {
  const denied = useWorkspaceDenial();
  const lastSent = useRef(-Infinity);

  useEffect(() => {
    const controller = new AbortController();

    function recordActivity(event?: Event) {
      if (event && !event.isTrusted) return;
      if (document.visibilityState !== "visible" || !document.hasFocus()) return;
      const now = performance.now();
      if (now - lastSent.current < minimumActivityIntervalMs) return;

      lastSent.current = now;
      void fetch(`/api/v1/workspaces/${workspaceId}/presence`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ membershipVersion }),
        signal: controller.signal,
        referrerPolicy: "no-referrer",
      })
        .then((response) => denied(response, controller.signal))
        .catch(() => undefined);
    }

    recordActivity();
    window.addEventListener("pointerdown", recordActivity);
    window.addEventListener("keydown", recordActivity);
    window.addEventListener("wheel", recordActivity, { passive: true });

    return () => {
      controller.abort();
      window.removeEventListener("pointerdown", recordActivity);
      window.removeEventListener("keydown", recordActivity);
      window.removeEventListener("wheel", recordActivity);
    };
  }, [workspaceId, membershipVersion, denied]);

  return null;
}
