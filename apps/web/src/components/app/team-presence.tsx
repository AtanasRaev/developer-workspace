"use client";

import type { OnlineTeamMembers } from "@devws/contracts";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { MutationFeedback, SAVE_NO_SCRIPT, useApiMutation } from "./resource-mutation";

const pollIntervalMs = 4_000;
const snapshotLifetimeMs = 5_000;

export function TeamPresence({
  workspaceId,
  shareOnlinePresence,
  membershipVersion,
}: {
  workspaceId: string;
  shareOnlinePresence: boolean;
  membershipVersion: string | null;
}) {
  const endpoint = `/api/v1/workspaces/${workspaceId}/presence`;
  const nextEnabled = !shareOnlinePresence;
  const { issue, pending, blocked, refresh, submit } = useApiMutation((data) => {
    if (
      typeof data !== "object" ||
      data === null ||
      !("shareOnlinePresence" in data) ||
      data.shareOnlinePresence !== nextEnabled
    ) {
      throw new Error("Missing online presence preference.");
    }
  });
  const [members, setMembers] = useState<OnlineTeamMembers>();
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    let request: AbortController | undefined;
    let snapshotExpiry: number | undefined;

    async function readOnlineMembers() {
      if (request || document.visibilityState !== "visible") return;
      const controller = new AbortController();
      request = controller;
      const started = performance.now();
      try {
        const response = await fetch(`${endpoint}/online`, {
          cache: "no-store",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(pollIntervalMs - 1_000)]),
          referrerPolicy: "no-referrer",
        });
        if (!response.ok) throw new Error("Online members are unavailable.");
        const { data }: { data: OnlineTeamMembers } = await response.json();
        if (controller.signal.aborted) return;
        const remaining = snapshotLifetimeMs - (performance.now() - started);
        if (!Array.isArray(data) || remaining <= 0) {
          throw new Error("Online members are unavailable.");
        }
        window.clearTimeout(snapshotExpiry);
        setMembers(data);
        setUnavailable(false);
        snapshotExpiry = window.setTimeout(() => setMembers(undefined), remaining);
      } catch {
        if (controller.signal.aborted) return;
        window.clearTimeout(snapshotExpiry);
        setMembers(undefined);
        setUnavailable(true);
      } finally {
        if (request === controller) request = undefined;
      }
    }

    function onVisibilityChange() {
      if (document.visibilityState === "visible") {
        void readOnlineMembers();
      } else {
        request?.abort();
        request = undefined;
        window.clearTimeout(snapshotExpiry);
        setMembers(undefined);
        setUnavailable(false);
      }
    }

    void readOnlineMembers();
    const interval = window.setInterval(() => void readOnlineMembers(), pollIntervalMs);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      request?.abort();
      window.clearInterval(interval);
      window.clearTimeout(snapshotExpiry);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [endpoint]);

  return (
    <>
      <section aria-labelledby="share-online-presence" className="grid justify-items-start gap-2">
        <h2 id="share-online-presence" className="font-semibold">
          Share your online presence
        </h2>
        <p className="text-sm text-muted-foreground">
          When sharing is on, members of this Team can see that you are online for five minutes
          after activity in a page for this Team.
        </p>
        <noscript>
          <p>{SAVE_NO_SCRIPT}</p>
        </noscript>
        <MutationFeedback
          issue={issue}
          pending={pending}
          reloadLabel="Reload online presence"
          onReload={() => refresh()}
          reloadOnUnknown
        />
        <p className="text-sm" role="status">
          Sharing is {shareOnlinePresence ? "on" : "off"}.
        </p>
        <Button
          type="button"
          disabled={pending || blocked || issue?.kind === "unknown"}
          onClick={() =>
            void submit(
              "PATCH",
              endpoint,
              { shareOnlinePresence: nextEnabled, membershipVersion },
              "Your membership changed. Reload online presence.",
              () => refresh(),
            )
          }
        >
          {pending ? "Saving…" : shareOnlinePresence ? "Turn off sharing" : "Turn on sharing"}
        </Button>
      </section>
      <section aria-labelledby="online-team-members" className="grid gap-2">
        <h2 id="online-team-members" className="font-semibold">
          Online Team members
        </h2>
        {members?.length ? (
          <ul className="grid gap-1" aria-labelledby="online-team-members">
            {members.map(({ userId, name }) => (
              <li key={userId} className="wrap-anywhere">
                {name} · Online
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">
            {unavailable
              ? "Online members are unavailable."
              : members
                ? "No members are sharing online presence."
                : "Loading online members…"}
          </p>
        )}
      </section>
    </>
  );
}
