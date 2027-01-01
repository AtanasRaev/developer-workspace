"use client";

import { useHydrated } from "@/components/app/use-hydrated";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { historyLabels } from "@/components/app/herdr-labels";
import { WORKSPACE_ROLE_LABELS } from "@/components/app/workspace-role-labels";
import { useLeaveWarning } from "@/components/app/work-history/use-leave-warning";
import { Select } from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/surfaces";
import { Filters, Figures } from "../finance-list";
import { Person, columns, fields, useOverview } from "./overview";
import { Arrival, Feedback } from "@/components/app/teams/change";
import { useMembership } from "./membership";
import { MemberPanel } from "./member-panel";

export function Members({
  workspaceId,
  userId,
  team,
  owner,
}: {
  workspaceId: string;
  userId: string;
  team: string;
  owner: boolean;
}) {
  const params = useSearchParams();
  const cursor = params.get("cursor");
  const { snapshot, failed, reload } = useOverview(workspaceId, userId, cursor, false, owner);
  const ready = useHydrated();
  const [search, setSearch] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  useLeaveWarning(!!search, "Your member search will be lost.");
  const data = snapshot?.data ?? [];
  const origin = useRef<HTMLButtonElement>(null);
  const { actions, confirmation, member, show, change } = useMembership({
    owner: owner && !!snapshot?.owner,
    team,
    workspaceId,
    userId,
    reload,
    overview: data,
  });
  const showing = !!member || !!confirmation;
  useEffect(() => {
    const button = origin.current;
    if (!showing && button) {
      origin.current = null;
      if (!change.notice && !change.error) (button.isConnected ? button : heading.current)?.focus();
    }
  }, [showing, change.notice, change.error]);
  const labels = historyLabels(data.map(({ name, userId }) => ({ id: userId, name })));
  const projects = historyLabels(data.flatMap((item) => (item.project ? [item.project] : [])));
  const status = params.get("status");
  const project = params.get("project");
  const role = params.get("role");
  const filtered = data.filter(
    (item) =>
      item.name.toLowerCase().includes(search.trim().toLowerCase()) &&
      (!role || item.role === role) &&
      (!snapshot?.live ||
        ((!project || item.project?.id === project) &&
          (!status || (item.workStatus ?? "none") === status))),
  );
  const base = "/app/workspaces/" + workspaceId;
  const path = base + "/team";
  function href(changes: Record<string, string | null>, query = new URLSearchParams(params)) {
    for (const [key, value] of Object.entries(changes)) {
      if (value) query.set(key, value);
      else query.delete(key);
    }
    return path + (query.size ? "?" + query : "");
  }
  function filter(key: string, title: string, options: Map<string, string>) {
    const value = params.get(key) ?? "";
    return (
      <label className="grid min-w-0 gap-1 font-medium sm:max-w-52">
        {title}
        <Select
          disabled={!ready}
          value={value}
          onChange={(event) =>
            history.replaceState(
              null,
              "",
              href({ [key]: event.target.value }, new URLSearchParams(location.search)),
            )
          }
        >
          <option value="">All</option>
          {value && !options.has(value) && <option value={value}>—</option>}
          {Array.from(options, ([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </Select>
      </label>
    );
  }
  const next = snapshot?.pagination.nextCursor;
  return (
    <section className="grid min-w-0 gap-4 text-sm">
      {!confirmation && <Feedback change={change} />}
      <Arrival userId={userId} workspaceId={workspaceId} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold" tabIndex={-1} ref={heading}>
          Members
        </h2>
        {snapshot?.owner && (
          <a href={path + "/management"} className="underline">
            Manage members and invitations
          </a>
        )}
      </div>
      <Filters label="Search members" search={search} setSearch={setSearch}>
        {filter("role", "Role", new Map(Object.entries(WORKSPACE_ROLE_LABELS)))}
        {filter("project", "Project", projects)}
        {filter(
          "status",
          "Work status",
          new Map([
            ["Working", "Working"],
            ["Paused", "Paused"],
            ["none", "No shared status"],
          ]),
        )}
        {(role || project || status || search) && (
          <Button
            variant="outline"
            onClick={() => {
              setSearch("");
              history.replaceState(
                null,
                "",
                href(
                  { role: null, project: null, status: null },
                  new URLSearchParams(location.search),
                ),
              );
            }}
          >
            Clear filters
          </Button>
        )}
      </Filters>
      {snapshot && (
        <p className="text-muted-foreground">
          {filtered.length} of {data.length} {data.length === 1 ? "member" : "members"}
          {cursor || next ? " on this page" : ""}
          {!snapshot.live && !failed && (status || project) && (
            <span role="status">
              {" "}
              Work status and project filters are paused until live status loads.
            </span>
          )}
        </p>
      )}
      {failed && (
        <p role="alert">
          Live status is unavailable.
          {status || project ? " Work status and project filters are paused." : ""}
        </p>
      )}
      {snapshot ? (
        filtered.length ? (
          <Figures
            label="Team members"
            columns={columns}
            rows={filtered.map((item) => ({
              key: item.userId,
              heading: (
                <button
                  type="button"
                  className="max-w-full rounded-lg hover:underline"
                  aria-haspopup="dialog"
                  onClick={(event) => {
                    if (event.detail >= 2) return;
                    origin.current = event.currentTarget;
                    change.clear();
                    show({ memberId: item.userId });
                  }}
                >
                  <Person member={item} label={labels.get(item.userId)} />
                </button>
              ),
              values: fields(item, item.project ? projects.get(item.project.id) : undefined),
            }))}
          />
        ) : (
          <EmptyState>No matching members</EmptyState>
        )
      ) : (
        !failed && <p>Loading members…</p>
      )}
      <div className="flex flex-wrap items-center gap-4 text-muted-foreground">
        <p>Members choose what they share.</p>
        {cursor && (
          <a className="underline" href={href({ cursor: null })}>
            First page
          </a>
        )}
        {next && (
          <a className="underline" href={href({ cursor: next })}>
            Next page
          </a>
        )}
        <a className="ml-auto text-foreground underline" href={path + "/sharing"}>
          My sharing preferences
        </a>
      </div>
      {member && (
        <MemberPanel
          key={member.userId}
          workspaceId={workspaceId}
          actions={actions}
          member={member}
          label={labels.get(member.userId)}
          projectName={member.project ? projects.get(member.project.id) : undefined}
          failed={failed}
          close={() => show(undefined)}
        />
      )}
      {confirmation}
    </section>
  );
}
