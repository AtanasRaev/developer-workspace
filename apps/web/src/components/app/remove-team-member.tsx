"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { MutationFeedback, SAVE_NO_SCRIPT, useApiMutation } from "./resource-mutation";

export function RemoveTeamMember({
  workspaceId,
  userId,
  name,
  membershipVersion,
}: {
  workspaceId: string;
  userId: string;
  name: string;
  membershipVersion: string | null;
}) {
  const { issue, setIssue, pending, blocked, refresh, submit } = useApiMutation((data) => {
    if (
      typeof data !== "object" ||
      data === null ||
      !("userId" in data) ||
      data.userId !== userId
    ) {
      throw new Error("Missing removed user ID.");
    }
  });
  const [confirm, setConfirm] = useState(false);
  const [removed, setRemoved] = useState(false);
  const unavailable = pending || blocked || removed || issue?.kind === "unknown";

  async function remove() {
    if (unavailable) return;
    if (!confirm) {
      setConfirm(true);
      return;
    }
    const result = await submit(
      "DELETE",
      `/api/v1/workspaces/${workspaceId}/members`,
      { userId, membershipVersion },
      "This membership has changed. Reload the roster.",
      () => {
        setRemoved(true);
        refresh();
      },
    );
    if (result === "unknown") {
      setIssue({
        kind: "unknown",
        message: "The server did not confirm removal. Reload the roster.",
      });
    }
  }

  return (
    <div className="grid gap-2">
      <noscript>
        <p>{SAVE_NO_SCRIPT}</p>
      </noscript>
      <MutationFeedback
        issue={issue}
        pending={pending}
        reloadLabel="Reload roster"
        onReload={() => refresh()}
        reloadOnUnknown
      />
      {confirm ? (
        <p className="wrap-anywhere" role="status">
          Remove {name} from this Team? They will lose access to this workspace.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant={confirm ? "default" : "outline"}
          aria-label={confirm ? undefined : `Remove member: ${name}`}
          disabled={unavailable}
          onClick={remove}
        >
          {pending ? "Saving…" : confirm ? "Confirm removal" : "Remove member"}
        </Button>
        {confirm ? (
          <Button
            type="button"
            variant="outline"
            disabled={unavailable}
            onClick={() => setConfirm(false)}
          >
            Cancel
          </Button>
        ) : null}
      </div>
    </div>
  );
}
