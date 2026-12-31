"use client";
import { startTransition, useState, useRef, useEffect } from "react";
import { TeamWorkspaceName } from "@devws/contracts/workspace-values";
import { Panel, Row } from "@/components/app/settings/panels";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { WORKSPACE_ROLE_LABELS } from "@/components/app/workspace-role-labels";
import { ChangeDialog } from "@/components/app/projects/change-dialog";
import { Feedback, useTeamChanges, workspaces, pages } from "@/components/app/teams/change";
import { useLeaveWarning } from "@/components/app/work-history/use-leave-warning";
import { useOverview } from "../overview";
import { Membership, type Person } from "../membership";

export function Management({
  workspaceId,
  userId,
  team,
  viewer,
  owner,
}: {
  workspaceId: string;
  userId: string;
  team: string;
  viewer: Person;
  owner: boolean;
}) {
  const { snapshot, reload } = useOverview(workspaceId, userId, null);
  const path = "/app/workspaces/" + workspaceId + "/team";
  const base = workspaces + "/" + workspaceId;
  const change = useTeamChanges(userId);
  const [edit, setEdit] = useState<{ original: string; text: string }>();
  const modal = useRef<HTMLDialogElement>(null);
  const [hasMember, setHasMember] = useState<boolean | null>();
  const eligible = snapshot?.data.some((item) => item.role === "MEMBER");
  const next = snapshot?.pagination.nextCursor;
  const { read } = change;
  useEffect(() => {
    if (!owner || eligible || !next) return;
    let current = true;
    void pages<Person>(read, base + "/members").then(
      (items) => {
        if (current) setHasMember(items.some((item) => item.role === "MEMBER"));
      },
      () => {
        if (current) setHasMember(null);
      },
    );
    return () => {
      current = false;
    };
  }, [owner, eligible, next, base, read]);
  const canTransfer = eligible || (next ? hasMember : eligible);
  const dirty = owner && !!edit && edit.original !== edit.text;
  const { refresh } = change;
  const editing = !!edit;
  useEffect(() => {
    if (!editing || !owner) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) refresh();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [editing, owner, refresh]);
  useLeaveWarning(dirty, "Your new Team name will be lost.");
  async function open() {
    const { data } = await (await change.read(base)).json();
    if (data.ownerId !== userId || data.role !== "OWNER") return change.refresh();
    startTransition(() => {
      if (data.name !== team) change.refresh();
      setEdit({ original: data.name, text: data.name });
    });
  }
  async function rename() {
    const parsed = TeamWorkspaceName.safeParse(edit?.text);
    if (!parsed.success) return change.setError("Enter a valid Team name.");
    const result = await change.write(
      base,
      "PATCH",
      { name: parsed.data },
      "The Team changed. Check its current name.",
      (data) => data.id === workspaceId && typeof data.name === "string",
    );
    if (!result) return;
    change.refresh();
    if (result.kind === "confirmed") {
      setEdit(undefined);
      change.setNotice({ text: "Team name saved." });
    } else if (result.kind === "unknown") {
      const { data } = await (await change.read(base)).json();
      change.setError("The server did not confirm the change. Current Team name: " + data.name);
      if (data.name === parsed.data) setEdit(undefined);
    }
  }
  const link = buttonVariants({ variant: "outline" });
  return (
    <Panel title={team} icon="team">
      <Row title="Your role" hint={viewer.name} feedback={!edit && <Feedback change={change} />}>
        <strong>{WORKSPACE_ROLE_LABELS[viewer.role]}</strong>
      </Row>
      {owner && (
        <>
          <Row title="Team name" hint={team}>
            <Button
              variant="outline"
              aria-disabled={change.pending}
              onClick={() => void change.run(open)}
            >
              Rename Team
            </Button>
          </Row>
          <Row title="Members" hint="Open a member’s details to manage their access.">
            <div className="flex flex-wrap gap-2">
              <a href={path} className={link}>
                View members
              </a>
              <a href={path + "/invitations"} className={link}>
                View invitations
              </a>
            </div>
          </Row>
          <Row
            title="Transfer ownership"
            hint={
              canTransfer
                ? "Choose a current Member to become the new Owner."
                : canTransfer === false
                  ? "Invite a Member before you transfer ownership."
                  : hasMember === null
                    ? "Could not load members."
                    : "Checking members…"
            }
          >
            <Membership
              change={change}
              team={team}
              workspaceId={workspaceId}
              userId={userId}
              reload={reload}
              overview={snapshot?.data}
              canTransfer={!!canTransfer}
            />
            {canTransfer === false ? (
              <a className="underline" href={path + "/invitations"}>
                Open invitations
              </a>
            ) : null}
          </Row>
          <Row title="Leave Team" hint="Transfer ownership before you leave this Team." />
        </>
      )}
      {viewer.role === "MEMBER" && (
        <Row title="Leave Team" hint="You will lose access to this Team and its projects.">
          <Membership
            change={change}
            team={team}
            workspaceId={workspaceId}
            userId={userId}
            leave={viewer}
            overview={snapshot?.data}
            reload={reload}
          />
        </Row>
      )}
      {owner && edit && (
        <ChangeDialog
          modal={modal}
          title="Rename Team"
          pending={change.pending}
          label="Save name"
          dismiss={() => {
            if (!dirty || confirm("Discard the new Team name?")) {
              setEdit(undefined);
              change.setError("");
            }
          }}
          submit={(event) => {
            event.preventDefault();
            void change.run(rename);
          }}
        >
          {team !== edit.original && (
            <p role="status">The Team name changed to {team}. The last save sets the name.</p>
          )}
          <label className="grid gap-1">
            Team name
            <Input
              required
              autoComplete="off"
              disabled={change.pending}
              value={edit.text}
              onChange={(event) => setEdit({ ...edit, text: event.target.value })}
            />
          </label>
          <Feedback change={change} />
        </ChangeDialog>
      )}
    </Panel>
  );
}
