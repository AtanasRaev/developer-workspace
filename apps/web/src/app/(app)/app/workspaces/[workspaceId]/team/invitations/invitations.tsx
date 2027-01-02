"use client";
import { Icon } from "@/components/ui/icon";
import { useContext, useEffect, useRef, useState, useTransition } from "react";
import { TeamHeader } from "../team-header";
import { useOverview } from "../overview";
import { AccessDenied } from "@/components/app/workspace-access";
import { confirmDiscard, useLeaveWarning } from "@/components/app/work-history/use-leave-warning";
import { Panel, Row } from "@/components/app/settings/panels";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ChangeDialog } from "@/components/app/projects/change-dialog";
import {
  Feedback,
  useTeamChanges,
  workspaces,
  invitationError,
} from "@/components/app/teams/change";
import { isId } from "@/components/app/directory-read";
import { Expiry } from "@/components/app/teams/expiry";

type Invitation = { id: string; email: string; expiresAt: string };
export function Invitations({
  workspaceId,
  userId,
  team,
  items,
  zone,
}: {
  workspaceId: string;
  userId: string;
  team: string;
  items: Invitation[];
  zone: string;
}) {
  const { snapshot } = useOverview(workspaceId, userId, null, true);
  const deny = useContext(AccessDenied);
  useEffect(() => {
    if (snapshot && !snapshot.owner) queueMicrotask(() => deny?.("Checking access…"));
  }, [snapshot, deny]);
  const change = useTeamChanges(userId);
  const modal = useRef<HTMLDialogElement>(null);
  const [dialog, setDialog] = useState<"invite" | Invitation>();
  const [email, setEmail] = useState("");
  const [checking, start] = useTransition();
  const issuing = dialog === "invite";
  const path = workspaces + "/" + workspaceId + "/invitations";
  const [blocked, setBlocked] = useState(false);
  useLeaveWarning(!!email);
  function open(next: "invite" | Invitation) {
    change.setError("");
    change.setNotice(undefined);
    setDialog(next);
  }
  function close() {
    setDialog(undefined);
    setEmail("");
  }
  async function save() {
    if (!dialog) return;
    const result = await change.write(
      path,
      issuing ? "POST" : "DELETE",
      issuing ? { email: email.trim() } : { invitationId: dialog.id },
      issuing ? invitationError : "This invitation is no longer available.",
      (data) => (issuing ? isId(data.id) : data.id === dialog.id),
      !issuing,
    );
    if (!result) return;
    if (result.kind === "confirmed") {
      change.setNotice({
        text: issuing
          ? "Invitation created. Ask the invitee to open Team invitations in the app."
          : "Invitation revoked.",
      });
    }
    if (result.kind === "unknown") {
      setBlocked(true);
      close();
      await (await change.read(path)).json();
      change.setError(
        "The server did not confirm the change. Check the pending invitations below.",
      );
      setBlocked(false);
    } else if (result.kind === "confirmed" || (!issuing && result.conflict)) close();
    start(() => change.refresh());
  }
  return (
    <>
      <TeamHeader
        workspaceId={workspaceId}
        userId={userId}
        owner
        current="team/invitations"
        actions={
          <Button disabled={checking || blocked} onClick={() => open("invite")}>
            <Icon name="person" className="size-4" />
            Invite member
          </Button>
        }
      />
      <Panel title="Pending invitations" icon="team">
        <Row
          title={team}
          hint="Invitations expire in 7 days. Only verified accounts can join. No email will be sent."
          feedback={!dialog && <Feedback change={change} />}
        ></Row>
        {items.length ? (
          <ul aria-label="Pending invitations" className="divide-y">
            {items.map((item) => (
              <li key={item.id}>
                <Row title={item.email} hint={<Expiry value={item.expiresAt} zone={zone} />}>
                  <Button
                    variant="outline"
                    disabled={checking || blocked}
                    onClick={(event) => {
                      if (event.detail < 2) open(item);
                    }}
                  >
                    Revoke invitation
                  </Button>
                </Row>
              </li>
            ))}
          </ul>
        ) : (
          <p className="p-5">No pending invitations.</p>
        )}
      </Panel>
      <a href="/app/teams/invitations" className="w-fit underline">
        Your incoming invitations
      </a>
      {dialog && (
        <ChangeDialog
          modal={modal}
          title={issuing ? "Invite a team member" : "Revoke invitation?"}
          label={issuing ? "Invite member" : "Confirm revocation"}
          pending={change.pending}
          dismiss={() => {
            if (!email || confirmDiscard("Discard the invitation address?")) {
              close();
              change.setError("");
            }
          }}
          submit={(event) => {
            event.preventDefault();
            void change.run(save);
          }}
        >
          {issuing ? (
            <>
              <p>
                Invite an existing DevAxis account with a verified email address to join {team} as a
                Member.
              </p>
              <label className="grid min-w-0 gap-1">
                Invitee email
                <Input
                  required
                  disabled={change.pending}
                  type="email"
                  autoComplete="off"
                  maxLength={254}
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </label>
              <p>The invitation appears in DevAxis for 7 days. No email will be sent.</p>
            </>
          ) : (
            <p>
              Revoke the invitation for {dialog.email} to join {team}? They can no longer use this
              invitation.
            </p>
          )}
          <Feedback change={change} />
        </ChangeDialog>
      )}
    </>
  );
}
