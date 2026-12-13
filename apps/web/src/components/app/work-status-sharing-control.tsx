"use client";

import { Button } from "@/components/ui/button";
import { MutationFeedback, SAVE_NO_SCRIPT, useApiMutation } from "./resource-mutation";

export function WorkStatusSharingControl({
  workspaceId,
  enabled,
  membershipVersion,
}: {
  workspaceId: string;
  enabled: boolean;
  membershipVersion: string | null;
}) {
  const nextEnabled = !enabled;
  const { issue, pending, blocked, refresh, submit } = useApiMutation((data) => {
    if (
      typeof data !== "object" ||
      data === null ||
      !("shareWorkStatus" in data) ||
      data.shareWorkStatus !== nextEnabled
    ) {
      throw new Error("Missing work status sharing result.");
    }
  });

  return (
    <section aria-labelledby="share-work-status" className="grid justify-items-start gap-2">
      <h2 id="share-work-status" className="font-semibold">
        Share your work status
      </h2>
      <p className="text-sm text-muted-foreground">
        When sharing is on, Team members can see Working or Paused while you have an unfinished
        timer in this Team.
      </p>
      <noscript>
        <p>{SAVE_NO_SCRIPT}</p>
      </noscript>
      <MutationFeedback
        issue={issue}
        pending={pending}
        reloadLabel="Reload work status"
        onReload={() => refresh()}
        reloadOnUnknown
      />
      <p className="text-sm" role="status">
        Sharing is {enabled ? "on" : "off"}.
      </p>
      <Button
        type="button"
        disabled={pending || blocked || issue?.kind === "unknown"}
        onClick={() =>
          void submit(
            "PATCH",
            `/api/v1/workspaces/${workspaceId}/work-status`,
            { shareWorkStatus: nextEnabled, membershipVersion },
            "Your membership changed. Reload work status.",
            () => refresh(),
          )
        }
      >
        {pending ? "Saving…" : enabled ? "Turn off sharing" : "Turn on sharing"}
      </Button>
    </section>
  );
}
