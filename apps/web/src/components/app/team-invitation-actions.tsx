"use client";

import { type FormEvent, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MutationFeedback, SAVE_NO_SCRIPT, useApiMutation } from "./resource-mutation";

function readResult(data: unknown) {
  if (typeof data !== "object" || data === null || !("id" in data) || typeof data.id !== "string") {
    throw new Error("Missing invitation ID.");
  }
  return data.id;
}

export function IssueTeamInvitationForm({ workspaceId }: { workspaceId: string }) {
  const { issue, setIssue, pending, blocked, refresh, submit } = useApiMutation(readResult);
  const [created, setCreated] = useState(false);
  const unavailable = pending || blocked || issue?.kind === "unknown";

  async function issueInvitation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (unavailable) return;
    const form = event.currentTarget;
    setCreated(false);
    const email = new FormData(form).get("email");
    const result = await submit(
      "POST",
      `/api/v1/workspaces/${workspaceId}/invitations`,
      { email },
      "Check that this address belongs to an existing account with a verified email, that it has no pending invitation or membership, and that the limit of 50 pending invitations is clear.",
      () => {
        form.reset();
        setCreated(true);
        refresh();
      },
    );
    if (result === "unknown") {
      setIssue({
        kind: "unknown",
        message:
          "The server did not confirm the invitation. Reload before you send another invitation.",
      });
    }
  }

  return (
    <form method="post" action="/app" onSubmit={issueInvitation} className="grid gap-3">
      <noscript>
        <p>{SAVE_NO_SCRIPT}</p>
      </noscript>
      <MutationFeedback
        issue={issue}
        pending={pending}
        reloadLabel="Reload invitations"
        onReload={() => refresh()}
        reloadOnUnknown
      />
      <div className="grid gap-2">
        <Label htmlFor="invitee-email">Invitee email</Label>
        <Input
          id="invitee-email"
          name="email"
          type="email"
          required
          maxLength={254}
          disabled={unavailable}
        />
      </div>
      <Button type="submit" className="w-fit" disabled={unavailable}>
        {pending ? "Saving…" : "Invite member"}
      </Button>
      <p role="status" className="text-sm">
        {created ? "Invitation created. Ask the invitee to open Team invitations in the app." : ""}
      </p>
    </form>
  );
}

export function TeamInvitationActionButton({
  id,
  workspaceId,
}: {
  id: string;
  workspaceId?: string;
}) {
  const { issue, pending, blocked, refresh, submit } = useApiMutation(readResult);
  const [saved, setSaved] = useState(false);
  const revoke = workspaceId !== undefined;
  const label = revoke ? "Revoke invitation" : "Accept invitation";

  async function act() {
    if (pending || blocked || saved) return;
    const result = await submit(
      revoke ? "DELETE" : "POST",
      revoke ? `/api/v1/workspaces/${workspaceId}/invitations` : "/api/v1/team-invitations",
      { invitationId: id },
      "This invitation is no longer available.",
      () => {
        setSaved(true);
        refresh(revoke ? undefined : "/app");
      },
    );
    if (result === "rejected") refresh();
  }

  return (
    <div className="grid justify-items-start gap-2">
      <noscript>
        <p>{SAVE_NO_SCRIPT}</p>
      </noscript>
      <MutationFeedback
        issue={issue}
        pending={pending}
        reloadLabel="Reload invitations"
        onReload={() => refresh()}
      />
      <Button type="button" variant="outline" disabled={pending || blocked || saved} onClick={act}>
        {pending ? "Saving…" : label}
      </Button>
    </div>
  );
}
