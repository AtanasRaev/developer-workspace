"use client";
import type { TeamOverviewItem, WorkspaceRole } from "@devws/contracts";
import {
  type ComponentProps,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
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
type Choice = {
  action: Action;
  team: string;
  pageName: string;
  people: Person[];
  selected: string;
  roster: string;
  invalid?: boolean;
  failed?: boolean;
};

function reconcile(choice: Choice, people: Person[], roster: string) {
  const prior = choice.people.find((item) => item.userId === choice.selected);
  const invalid =
    choice.invalid ||
    (!!prior &&
      !people.some(
        (item) =>
          item.userId === prior.userId && item.membershipVersion === prior.membershipVersion,
      ));
  return { ...choice, roster, people, invalid, selected: invalid ? "" : choice.selected };
}

export function MemberActions(props: Omit<ComponentProps<typeof Membership>, "change">) {
  const change = useTeamChanges(props.userId);
  return <Membership {...props} change={change} />;
}

export function Membership({
  change,
  workspaceId,
  userId,
  leave,
  memberId,
  team,
  overview,
  canTransfer = true,
  children,
  closePanel,
  reload,
}: {
  change: ReturnType<typeof useTeamChanges>;
  workspaceId: string;
  userId: string;
  leave?: Person;
  memberId?: string;
  team: string;
  overview?: TeamOverviewItem[];
  canTransfer?: boolean;
  children?: (actions: ReactNode) => ReactNode;
  closePanel?: () => void;
  reload: () => void;
}) {
  const deny = useContext(AccessDenied);
  const modal = useRef<HTMLDialogElement>(null);
  const [choice, choose] = useState<Choice>();
  const base = workspaces + "/" + workspaceId;
  const path = base + "/members";
  const { read } = change;
  // Ignore presence, activity and project changes. Only the roster has membership versions.
  const roster = JSON.stringify(
    overview?.map(({ userId, name, role }) => [userId, name, role]) ?? [],
  );
  const checking = !!choice && !leave && !choice.failed && choice.roster !== roster;
  useEffect(() => {
    if (!checking) return;
    let active = true;
    void pages<Person>(read, path).then(
      (items) => {
        if (active)
          choose(
            (previous) =>
              previous &&
              reconcile(
                previous,
                items.filter((item) => item.role === "MEMBER"),
                roster,
              ),
          );
      },
      () => {
        if (active) choose((previous) => previous && { ...previous, selected: "", failed: true });
      },
    );
    return () => {
      active = false;
    };
  }, [checking, roster, read, path]);
  useEffect(() => {
    if (memberId && !choice && !overview?.some((item) => item.userId === memberId)) closePanel?.();
  }, [memberId, choice, overview, closePanel]);
  if (choice && team !== choice.pageName) choose({ ...choice, team, pageName: team });
  else if (
    choice &&
    leave &&
    !choice.invalid &&
    choice.people[0]?.membershipVersion !== leave.membershipVersion
  )
    choose(reconcile(choice, [leave], roster));
  const person = choice?.people.find((item) => item.userId === choice.selected);
  const labels = historyLabels(
    (choice?.people ?? []).map((item) => ({ name: item.name, id: item.userId })),
  );
  const name =
    person &&
    (leave
      ? (overview?.find((item) => item.isYou)?.name ?? leave.name)
      : labels.get(person.userId));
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
    choose({ action, team: data.name, pageName: team, people, selected, roster });
  }
  async function save() {
    if (!choice || !person || checking) return;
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
  const actions = (
    <div className="flex flex-wrap gap-2">
      {leave ? (
        trigger("leave", "Leave Team")
      ) : (
        <>
          {canTransfer && trigger("transfer", "Transfer ownership")}
          {memberId && trigger("remove", "Remove member")}
        </>
      )}
      {memberId && !choice && <Feedback change={change} />}
    </div>
  );
  return (
    <>
      {children ? children(actions) : actions}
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
          disabled={!person || checking}
          pending={change.pending}
          dismiss={() => choose(undefined)}
          submit={(event) => {
            event.preventDefault();
            void change.run(save);
          }}
        >
          {choice.failed ? (
            <p role="alert">
              Could not check the current members. Close this dialog and try again.
            </p>
          ) : (
            choice.invalid && (
              <p role="alert">
                The membership changed, so{" "}
                {memberId || leave || !choice.people.length
                  ? "close this dialog and check the current members."
                  : "select a current Member."}
              </p>
            )
          )}
          {choice.action === "transfer" ? (
            <>
              {!memberId && (
                <label className="grid min-w-0 gap-1">
                  New Owner of {choice.team}
                  <Select
                    required
                    disabled={change.pending || checking || choice.failed}
                    value={choice.selected}
                    onChange={(event) =>
                      choose({ ...choice, selected: event.target.value, invalid: false })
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
            person && (
              <>
                <p>
                  {leave ? "You (" + name + ")" : name} will lose access to {choice.team}{" "}
                  immediately.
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
          <Feedback change={change} />
        </ChangeDialog>
      )}
    </>
  );
}
