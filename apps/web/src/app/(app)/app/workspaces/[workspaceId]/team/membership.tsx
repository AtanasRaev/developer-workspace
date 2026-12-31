"use client";
import type { WorkspaceRole } from "@devws/contracts";
import { useContext, useRef, useState } from "react";
import { AccessDenied } from "@/components/app/workspace-access";
import { ChangeDialog } from "@/components/app/projects/change-dialog";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { historyLabels } from "@/components/app/herdr-labels";
import {
  pages,
  useTeamChanges,
  Feedback,
  workspaces,
  changed,
} from "@/components/app/teams/change";

export type Person = {
  userId: string;
  name: string;
  role: WorkspaceRole;
  membershipVersion: string | null;
};
type Action = "transfer" | "remove" | "leave";
type Choice = { action: Action; team: string; people: Person[]; selected: string };

export function Membership({
  workspaceId,
  userId,
  leave,
  memberId,
  reload,
}: {
  workspaceId: string;
  userId: string;
  leave?: Person;
  memberId?: string;
  reload: () => void;
}) {
  const change = useTeamChanges(userId);
  const deny = useContext(AccessDenied);
  const modal = useRef<HTMLDialogElement>(null);
  const [choice, choose] = useState<Choice>();
  const base = workspaces + "/" + workspaceId;
  const path = base + "/members";
  const person = choice?.people.find((item) => item.userId === choice.selected);
  const labels = historyLabels(
    (choice?.people ?? []).map((item) => ({ name: item.name, id: item.userId })),
  );
  const name = person && labels.get(person.userId);
  function update() {
    change.refresh();
    reload();
  }
  async function open(action: Action) {
    const { data } = await (await change.read(base)).json();
    if (leave ? data.role !== "MEMBER" : data.ownerId !== userId) {
      change.setError(changed);
      return update();
    }
    const people = leave
      ? [leave]
      : (await pages<Person>(change.read, path)).filter((item) => item.role === "MEMBER");
    const selected = leave?.userId ?? memberId ?? "";
    if (!people.length || (selected && !people.some((item) => item.userId === selected))) {
      change.setError(changed);
      return update();
    }
    choose({ action, team: data.name, people, selected });
  }
  async function save() {
    if (!choice || !person) return;
    const transfer = choice.action === "transfer";
    const { userId: target, membershipVersion } = person;
    const result = await change.write(
      leave ? path + "/self" : path,
      transfer ? "PATCH" : "DELETE",
      leave ? { membershipVersion } : { userId: target, membershipVersion },
      changed,
      (data) => (transfer ? data.ownerId : data.userId) === target,
    );
    if (!result) return;
    choose(undefined);
    if (leave) {
      if (
        result.kind === "confirmed" ||
        (result.kind === "unknown" &&
          !(await change.list()).some((team) => team.id === workspaceId))
      ) {
        deny?.("Checking access…", <main id="main-content">Opening My teams…</main>);
        location.replace("/app/teams");
        return;
      }
    } else if (result.kind === "unknown") {
      const { data } = await (await change.read(base)).json();
      if (data.ownerId !== userId) {
        change.setError("");
        change.setNotice({ text: "You no longer own this Team." });
      } else {
        const roster = await pages<Person>(change.read, path);
        if (
          !roster.some(
            (item) => item.userId === target && item.membershipVersion === membershipVersion,
          )
        ) {
          change.setError(changed);
        }
      }
    }
    if (result.kind === "confirmed")
      change.setNotice({ text: transfer ? "Ownership transferred." : "Member removed." });
    update();
  }
  const trigger = (action: Action, label: string) => (
    <Button
      variant="outline"
      aria-disabled={change.pending}
      aria-haspopup="dialog"
      onClick={(event) => {
        if (event.detail < 2) void change.run(() => open(action));
      }}
    >
      {label}
    </Button>
  );
  return (
    <div className="flex flex-wrap gap-2">
      {leave ? (
        trigger("leave", "Leave Team")
      ) : (
        <>
          {trigger("transfer", "Transfer ownership")}
          {memberId && trigger("remove", "Remove member")}
        </>
      )}
      {!choice && <Feedback change={change} />}
      {choice && (
        <ChangeDialog
          modal={modal}
          title={
            choice.action === "transfer"
              ? "Transfer ownership?"
              : leave
                ? "Leave Team?"
                : "Remove member?"
          }
          label={
            choice.action === "transfer"
              ? "Confirm transfer"
              : leave
                ? "Confirm leave"
                : "Confirm removal"
          }
          disabled={!person}
          pending={change.pending}
          dismiss={() => choose(undefined)}
          submit={(event) => {
            event.preventDefault();
            void change.run(save);
          }}
        >
          {choice.action === "transfer" ? (
            <>
              {!memberId && (
                <label className="grid min-w-0 gap-1">
                  New Owner of {choice.team}
                  <Select
                    required
                    disabled={change.pending}
                    value={choice.selected}
                    onChange={(event) => choose({ ...choice, selected: event.target.value })}
                  >
                    <option value="">Select a Member</option>
                    {Array.from(labels, ([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </Select>
                </label>
              )}
              {person && (
                <>
                  <p>
                    Transfer ownership of {choice.team} to {name}? This takes effect immediately.
                  </p>
                  <ul className="grid list-disc gap-2 pl-5">
                    <li>
                      You become a Member. You lose access to this Team&apos;s time entries, rates,
                      earnings, invoices and exports.
                    </li>
                    <li>
                      {name} becomes the Owner and can see all of this Team&apos;s financial
                      records, including past ones.
                    </li>
                    <li>
                      GitHub data stops for connected projects until {name} connects them with their
                      own GitHub account. If {name} already connected a project, DevAxis checks
                      access again instead. Links already saved on tasks and sessions stay.
                    </li>
                    <li>Only {name} can transfer ownership back.</li>
                  </ul>
                  <p>You keep access to your own sessions.</p>
                </>
              )}
            </>
          ) : (
            <>
              <p>
                {leave ? "You (" + name + ")" : name} will lose access to {choice.team} immediately.
              </p>
              <ul className="grid list-disc gap-2 pl-5">
                <li>The Team closes any unfinished timer and saves the time as non-billable.</li>
                <li>The Team deletes open task assignments and sharing settings.</li>
                <li>Recorded sessions stay with the Team.</li>
                <li>Rejoining does not restore the timer, assignments or sharing settings.</li>
              </ul>
            </>
          )}
          <Feedback change={change} />
        </ChangeDialog>
      )}
    </div>
  );
}
