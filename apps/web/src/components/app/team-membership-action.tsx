"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { MutationFeedback, SAVE_NO_SCRIPT, useApiMutation } from "./resource-mutation";

type MembershipActionProps = {
  workspaceId: string;
  membershipVersion: string | null;
} & (
  | { action: "leave"; userId: string }
  | { action: "remove" | "transfer"; userId: string; name: string }
);

export function TeamMembershipAction(props: MembershipActionProps) {
  const { action, workspaceId, userId, membershipVersion } = props;
  const leave = action === "leave";
  const transfer = action === "transfer";
  const label = leave ? "Leave Team" : transfer ? "Transfer ownership" : "Remove member";
  const confirmation = leave
    ? "Leave this Team? You will lose access to this workspace."
    : props.action === "transfer"
      ? `Transfer ownership to ${props.name}? Your role will change to Member.`
      : `Remove ${props.name} from this Team? They will lose access to this workspace.`;
  const confirmLabel = leave ? "Confirm leave" : transfer ? "Confirm transfer" : "Confirm removal";
  const reloadPath = action === "remove" ? undefined : "/app";
  const reloadLabel = action === "remove" ? "Reload roster" : "Reload overview";
  const { issue, setIssue, pending, blocked, refresh, submit } = useApiMutation((data) => {
    const field = transfer ? "ownerId" : "userId";
    if (
      typeof data !== "object" ||
      data === null ||
      (data as Record<string, unknown>)[field] !== userId
    ) {
      throw new Error("Missing membership result.");
    }
  });
  const [confirm, setConfirm] = useState(false);
  const [saved, setSaved] = useState(false);
  const unavailable = pending || blocked || saved || issue?.kind === "unknown";

  async function changeMembership() {
    if (unavailable) return;
    if (!confirm) {
      setConfirm(true);
      return;
    }
    const result = await submit(
      transfer ? "PATCH" : "DELETE",
      `/api/v1/workspaces/${workspaceId}/members${leave ? "/self" : ""}`,
      leave ? { membershipVersion } : { userId, membershipVersion },
      `This membership has changed. ${reloadLabel}.`,
      () => {
        setSaved(true);
        refresh(reloadPath);
      },
    );
    if (result === "unknown") {
      setIssue({
        kind: "unknown",
        message: `The server did not confirm the change. ${reloadLabel}.`,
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
        reloadLabel={reloadLabel}
        onReload={() => refresh(reloadPath)}
        reloadOnUnknown
      />
      {confirm ? (
        <p className="wrap-anywhere" role="status">
          {confirmation}
          {!transfer &&
            " The app closes any unfinished timer for this membership and saves the worked time as non-billable."}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant={confirm ? "default" : "outline"}
          aria-label={confirm || props.action === "leave" ? undefined : `${label}: ${props.name}`}
          disabled={unavailable}
          onClick={changeMembership}
        >
          {pending ? "Saving…" : confirm ? confirmLabel : label}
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
