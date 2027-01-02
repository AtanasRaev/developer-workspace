"use client";
import { changeDocument } from "@/components/app/work-history/use-leave-warning";
import type { TeamOverviewItem, WorkspaceRole } from "@devws/contracts";
import { useContext, useEffect, useEffectEvent, useRef, useState } from "react";
import { AccessDenied } from "@/components/app/workspace-access";
import { ChangeDialog } from "@/components/app/projects/change-dialog";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { historyLabels } from "@/components/app/herdr-labels";
import { pages, useTeamChanges, workspaces, changed } from "@/components/app/teams/change";

export type Person = {
  userId: string;
  name: string;
  role: WorkspaceRole;
  membershipVersion: string | null;
};
type Action = "transfer" | "remove" | "leave";
type Choice = {
  action: Action;
  fixed: boolean;
  team: string;
  pageName: string;
  people: Person[];
  selected: string;
  roster?: string;
  invalid?: boolean;
  failed?: boolean;
};

const titles = { transfer: "Transfer ownership", remove: "Remove member", leave: "Leave Team" };

export function useMembership({
  owner,
  workspaceId,
  userId,
  viewer,
  isMember,
  team,
  overview,
  canTransfer = true,
  reload,
}: {
  workspaceId: string;
  userId: string;
  isMember?: boolean;
  viewer?: Person;
  team: string;
  overview?: TeamOverviewItem[];
  canTransfer?: boolean;
  owner: boolean;
  reload: () => void;
}) {
  const deny = useContext(AccessDenied);
  const modal = useRef<HTMLDialogElement>(null);
  const [dialog, show] = useState<
    Choice | { memberId: string } | { original: string; text: string }
  >();
  const memberId = dialog && "memberId" in dialog ? dialog.memberId : undefined;
  const member = memberId ? overview?.find((item) => item.userId === memberId) : undefined;
  const edit = dialog && "original" in dialog ? dialog : undefined;
  const choice = dialog && "action" in dialog ? dialog : undefined;
  const base = workspaces + "/" + workspaceId;
  const path = base + "/members";
  const actionable = owner && member?.role === "MEMBER";
  const change = useTeamChanges(userId, !!viewer || actionable || (owner && !!choice));
  const { read, account, pending, sent } = change;
  const person = choice?.people.find((item) => item.userId === choice.selected);
  const leaving = choice?.action === "leave";
  const lostRole = (leaving ? !isMember : !owner) && (choice || edit || pending);
  if (lostRole && !(pending && sent)) {
    if (!sent) change.cancelUnsent();
    show(undefined);
  } else if (memberId && !member) show(undefined);
  else if (choice && !pending) {
    if (change.error || change.notice) show(undefined);
    else if (team !== choice.pageName) show({ ...choice, team, pageName: team });
    else if (leaving && person && person.membershipVersion !== viewer?.membershipVersion)
      show({ ...choice, invalid: true, selected: "" });
  }
  // Presence and activity do not affect the displayed membership versions.
  const roster =
    leaving || !choice
      ? ""
      : JSON.stringify(overview?.map(({ userId, name, role }) => [userId, name, role]) ?? []);
  const checking =
    !!choice &&
    !pending &&
    !choice.failed &&
    !(choice.invalid && choice.fixed) &&
    choice.roster !== roster;
  const check = useEffectEvent(async (signal: AbortSignal) => {
    if (!choice) return;
    try {
      let current = choice.team;
      if (choice.roster === undefined) {
        await account(signal);
        const { data } = await (await read(base, { signal })).json();
        if (leaving ? data.role !== "MEMBER" : data.ownerId !== userId || data.role !== "OWNER")
          return { ...choice, selected: "", invalid: true, fixed: true, roster };
        current = data.name;
      }
      const people =
        leaving && viewer
          ? [viewer]
          : (await pages<Person>((url) => read(url, { signal }), path)).filter(
              (item) => item.role === "MEMBER",
            );
      const next = people.find((item) => item.userId === choice.selected);
      const invalid =
        choice.invalid ||
        !people.length ||
        (!!choice.selected &&
          (!next || (!!person && person.membershipVersion !== next.membershipVersion)));
      return {
        ...choice,
        team: current,
        people,
        roster,
        invalid,
        selected: invalid ? "" : choice.selected,
      };
    } catch {
      return { ...choice, failed: true, selected: "" };
    }
  });
  useEffect(() => {
    if (!checking) return;
    const request = new AbortController();
    void check(request.signal).then((result) => {
      if (result && !request.signal.aborted) show(result);
    });
    return () => request.abort();
  }, [checking, roster]);
  const labels = historyLabels(
    (choice?.people ?? []).map((item) => ({ name: item.name, id: item.userId })),
  );
  const name =
    person &&
    (leaving && !pending
      ? (overview?.find((item) => item.isYou)?.name ?? person.name)
      : labels.get(person.userId));
  function open(action: Action) {
    if (pending) return;
    change.clear();
    show({
      action,
      fixed: !!memberId || action === "leave",
      team,
      pageName: team,
      people: [],
      selected: memberId ?? (isMember ? userId : ""),
    });
  }
  async function save() {
    if (!choice || !person || checking) return;
    const transfer = choice.action === "transfer";
    const { userId: target, membershipVersion } = person;
    const result = await change.write(
      leaving ? path + "/self" : path,
      transfer ? "PATCH" : "DELETE",
      leaving ? { membershipVersion } : { userId: target, membershipVersion },
      changed,
      (data) => (transfer ? data.ownerId : data.userId) === target,
    );
    if (!result) return;
    if (leaving) {
      if (
        result.kind === "confirmed" ||
        (result.kind === "unknown" &&
          !(await change.list()).some((team) => team.id === workspaceId))
      ) {
        deny?.(
          "Checking access…",
          <main id="main-content">
            <h1>Opening My teams…</h1>
          </main>,
        );
        changeDocument("replace", "/app/teams");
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
      change.setNotice({
        text: transfer
          ? name + " is now the Owner of " + choice.team + "."
          : name + " was removed from the Team.",
      });
    change.refresh();
    reload();
  }
  const trigger = (action: Action) => (
    <Button
      variant="outline"
      aria-disabled={pending}
      aria-haspopup="dialog"
      onClick={(event) => {
        if (event.detail < 2) open(action);
      }}
    >
      {titles[action]}
    </Button>
  );
  const actions = (!member || actionable) && (
    <div className="flex flex-wrap gap-2">
      {isMember && trigger("leave")}
      {owner && canTransfer && trigger("transfer")}
      {actionable && trigger("remove")}
    </div>
  );
  const confirmation = choice && (
    <ChangeDialog
      modal={modal}
      title={titles[choice.action] + "?"}
      label={"Confirm " + (choice.action === "remove" ? "removal" : choice.action)}
      disabled={!person || checking}
      pending={pending}
      dismiss={() => show(undefined)}
      submit={(event) => {
        event.preventDefault();
        if (person && !checking) void change.run(save);
      }}
    >
      {checking ? (
        <p role="status">Checking current members…</p>
      ) : choice.failed ? (
        <p role="alert">Could not check the current members. Close this dialog and try again.</p>
      ) : (
        choice.invalid && (
          <p role="alert">
            The membership changed, so{" "}
            {choice.fixed || !choice.people.length
              ? "close this dialog and check the current members."
              : "select a current Member."}
          </p>
        )
      )}
      {choice.action === "transfer" ? (
        <>
          {!choice.fixed && (
            <label className="grid min-w-0 gap-1">
              New Owner of {choice.team}
              <Select
                required
                disabled={pending || checking || choice.failed}
                value={choice.selected}
                onChange={(event) =>
                  show({ ...choice, selected: event.target.value, invalid: false })
                }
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
                  {name} becomes the Owner and can see all of this Team&apos;s financial records,
                  including past ones.
                </li>
                <li>
                  GitHub data stops for connected projects until {name} connects them with their own
                  GitHub account. If {name} already connected a project, DevAxis checks access again
                  instead. Links already saved on tasks and sessions stay.
                </li>
                <li>Only {name} can transfer ownership back.</li>
              </ul>
              <p>You keep access to your own sessions.</p>
            </>
          )}
        </>
      ) : (
        person && (
          <>
            <p>
              {leaving ? "You (" + name + ")" : name} will lose access to {choice.team} immediately.
            </p>
            <ul className="grid list-disc gap-2 pl-5">
              <li>The Team closes any unfinished timer and saves the time as non-billable.</li>
              <li>The Team deletes open task assignments and sharing settings.</li>
              <li>Recorded sessions stay with the Team.</li>
              <li>Rejoining does not restore the timer, assignments or sharing settings.</li>
            </ul>
          </>
        )
      )}
    </ChangeDialog>
  );
  return { actions, confirmation, edit, show, change, member };
}
