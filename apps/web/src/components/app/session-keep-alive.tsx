"use client";

import { apiFetch } from "@/lib/api/client";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { clearPrivatePage } from "./workspace-access";

// Reject the refreshed tree during render. Clean up the old document before paint.
export function AccountMarker({ userId, children }: { userId: string; children: ReactNode }) {
  const [account] = useState(userId);
  const changed = account !== userId;
  useLayoutEffect(() => {
    if (changed) clearPrivatePage(true);
  }, [changed]);
  if (changed) return null;
  return (
    <>
      <span hidden id="page-account" data-user-id={account} />
      {children}
    </>
  );
}

export const SESSION_EXPIRED = "devaxis:session-expired";

// Security can keep a confirmed password change on screen with a sign-in link.
export function shouldRedirectOnExpiry() {
  return window.dispatchEvent(new Event(SESSION_EXPIRED, { cancelable: true }));
}

/**
 * Keeps the session sliding. Server components read the session without a refresh, so this
 * component calls `GET /api/v1/me` once after the page loads. That route refreshes the session
 * when `updateAge` has passed and sends the new cookie. By default, on 401 the browser goes to `/sign-in`.
 * It renders nothing.
 */
export function SessionKeepAlive() {
  const router = useRouter();
  useEffect(() => {
    const controller = new AbortController();
    apiFetch("/api/v1/me", {
      credentials: "same-origin",
      cache: "no-store",
      signal: controller.signal,
    })
      .then(async (response) => {
        if (response.status === 401 && shouldRedirectOnExpiry()) {
          router.replace("/sign-in");
        }
        // Read the small body to its end, so that the request finishes and frees its connection.
        // A request with an unread body stays open until the page closes.
        await response.arrayBuffer();
      })
      .catch(() => {
        // A network error or an abort changes nothing. The next page load tries again.
      });
    return () => controller.abort();
  }, [router]);
  return null;
}
