"use client";
import { useEffect, useState, useTransition } from "react";
import { historyLabels } from "@/components/app/herdr-labels";
import { Panel, Row } from "@/components/app/settings/panels";
import { Button } from "@/components/ui/button";
import { Feedback, openTeam, useTeamChanges } from "@/components/app/teams/change";
import { Expiry } from "@/components/app/teams/expiry";

type Invitation = { id: string; workspaceName: string; expiresAt: string };
export function Incoming({
  userId,
  items,
  receipts,
  zone,
}: {
  userId: string;
  items: Invitation[];
  receipts: { id: string; workspaceId: string }[];
  zone: string;
}) {
  const change = useTeamChanges(userId);
  const [checking, start] = useTransition();
  const [accepted, setAccepted] = useState<string>();
  const labels = historyLabels(items.map((item) => ({ id: item.id, name: item.workspaceName })));
  const joined = receipts.find((row) => row.id === accepted);
  if (accepted && !checking && !joined) setAccepted(undefined);
  useEffect(() => {
    if (joined) openTeam(userId, joined.workspaceId, "joined");
  }, [joined, userId]);
  async function accept(item: Invitation) {
    const path = "/api/v1/team-invitations";
    const { data }: { data: Invitation[] } = await (await change.read(path)).json();
    const current = data.find((row) => row.id === item.id);
    if (!current || current.workspaceName !== item.workspaceName) {
      change.setError(
        current
          ? "The Team name changed. Check the invitation."
          : "This invitation is no longer available.",
      );
      return change.refresh();
    }
    const result = await change.write(
      path,
      "POST",
      { invitationId: item.id },
      "This invitation is no longer available.",
      (value) => value.id === item.id,
      true,
    );
    if (!result) return;
    if (result.kind === "confirmed" || result.kind === "unknown") {
      setAccepted(item.id);
      if (result.kind === "confirmed")
        change.setNotice({ text: "Invitation accepted. Sharing starts off." });
    }
    start(() => change.refresh());
  }
  return (
    <Panel title="Incoming invitations" icon="team">
      <div className="px-5 py-4">
        <p>When you join a Team, sharing starts off.</p>
        <Feedback change={change} />
      </div>
      {items.length ? (
        <ul aria-label="Pending team invitations" className="divide-y">
          {items.map((item) => (
            <li key={item.id}>
              <Row title={labels.get(item.id)} hint={<Expiry value={item.expiresAt} zone={zone} />}>
                <Button
                  disabled={checking || change.pending || !!joined}
                  onClick={(event) => {
                    if (event.detail < 2) void change.run(() => accept(item));
                  }}
                >
                  Accept invitation
                </Button>
              </Row>
            </li>
          ))}
        </ul>
      ) : (
        <p className="p-5">No pending invitations for your verified email address.</p>
      )}
    </Panel>
  );
}
