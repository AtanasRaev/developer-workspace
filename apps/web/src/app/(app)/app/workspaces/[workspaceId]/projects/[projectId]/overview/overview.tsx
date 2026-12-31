"use client";
import { Component, createRef, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/app/settings/panels";
import { TaskTable } from "@/components/app/task-directory/results";
import { canCreate } from "@/components/app/task-directory/change";
import { ProjectTimer } from "@/components/app/time-entries/project-timer";
import { CurrentProject } from "./mark";
import { NewTask } from "./new-task";
import { Figures, Finances, Time } from "./figures";
import { Agents, GitHub, Working } from "./activity";
import { useOverview } from "./use-overview";
import type { Key, Scope } from "./read";

// Capture the focused control before React removes it. A refresh elsewhere
// must leave the current focus alone.
class Blocks extends Component<{ children: ReactNode }> {
  private root = createRef<HTMLDivElement>();

  override getSnapshotBeforeUpdate() {
    const control = document.activeElement;
    if (!control || !this.root.current?.contains(control)) return null;
    const heading = control.closest('[data-slot="card"]')?.querySelector("h2");
    const timer = !!control.closest("[data-timer]");
    return { control, heading, timer };
  }

  override componentDidUpdate(
    _props: unknown,
    _state: unknown,
    previous: ReturnType<Blocks["getSnapshotBeforeUpdate"]>,
  ) {
    if (!previous || previous.control.isConnected || document.activeElement !== document.body)
      return;
    const heading = previous.heading?.isConnected
      ? previous.heading
      : document.querySelector<HTMLElement>(previous.timer ? "#project-timer" : "main h1");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }

  override render() {
    return (
      <div ref={this.root} className="grid min-w-0 grid-cols-1 gap-4 text-sm wrap-anywhere">
        {this.props.children}
      </div>
    );
  }
}

function link(href: string, label: string) {
  return (
    <a className="text-sm text-muted-foreground hover:underline" href={href}>
      {label} <span aria-hidden="true">→</span>
    </a>
  );
}
export function Overview({
  children,
  workspaceName,
  tasksPath,
  ...scope
}: Scope & { children: ReactNode; workspaceName: string; tasksPath: string }) {
  const {
    access: { owner, workspaceId, role },
    team,
    project,
  } = scope;
  const { results, repository, retry, checkAccess, refreshTimer } = useOverview(scope);
  const base = "/app/workspaces/" + workspaceId;
  const filter = "?projectId=" + project.id;
  const archived = !!project.archivedAt;
  const current = results.project?.value ?? project;
  const tasks = results.tasks?.value;
  const timer = results.timer?.value;
  const time = results.time?.value;
  const github = results.github?.value;
  const finances = results.finances?.value;
  const agents = results.agents?.value;
  const working = results.working?.value;
  function status(key: Key) {
    const part = results[key];
    if (part?.error)
      return (
        <div
          data-timer={key === "timer" ? "" : undefined}
          className="flex flex-wrap items-center gap-3 px-5 py-4"
        >
          {part.error}
          <Button variant="outline" onClick={() => retry(key)}>
            Try again
          </Button>
        </div>
      );
    if (!part) return <p className="px-5 py-4 text-muted-foreground">Loading…</p>;
  }
  return (
    <CurrentProject value={{ ...current, repository }}>
      {children}
      <Blocks>
        {results.project?.error && status("project")}
        <Figures {...{ tasks, time, github, finances, owner, archived }} />
        {(time?.fallback || finances?.history.timeZoneFallback) && (
          <p>Your time zone is unavailable. Dates use UTC.</p>
        )}
        {!archived && (
          <>
            {status("timer")}
            {timer && (
              <ProjectTimer
                userId={scope.access.userId}
                archived={false}
                team={team}
                canBill={owner}
                workspaceId={workspaceId}
                projectId={project.id}
                initial={timer}
                overview={{
                  checkAccess,
                  refresh: refreshTimer,
                  refreshWorking: () => retry("working"),
                }}
              />
            )}
          </>
        )}
        {team && !archived && (!working || working.length > 0) && (
          <Panel title="Working now" icon="team">
            {working ? <Working items={working} /> : status("working")}
          </Panel>
        )}
        <Panel
          title="Tasks"
          icon="tasks"
          actions={
            <div className="flex flex-wrap items-center gap-4">
              {link(tasksPath, "View all tasks")}
              {!archived && canCreate(role, team) && (
                <NewTask
                  {...{ scope, workspaceName, checkAccess }}
                  refresh={() => retry("tasks")}
                />
              )}
            </div>
          }
        >
          {tasks ? (
            tasks.items.length ? (
              <TaskTable items={tasks.items} tab={team ? "team" : "personal"} />
            ) : (
              <p className="px-5 py-4">No open tasks.</p>
            )
          ) : (
            status("tasks")
          )}
        </Panel>
        <Panel
          title="GitHub activity"
          icon="orbit"
          actions={
            <div className="flex flex-wrap items-center gap-4">
              {link(base + "/projects/" + project.id + "/github", "View GitHub")}
              {!archived && !results.github?.error && (
                <Button aria-disabled={!github} variant="outline" onClick={() => retry("github")}>
                  Refresh
                </Button>
              )}
            </div>
          }
        >
          {archived ? (
            <p className="px-5 py-4">GitHub lists are unavailable for archived projects.</p>
          ) : github ? (
            <GitHub data={github} />
          ) : (
            status("github")
          )}
        </Panel>
        <div
          className={
            "grid min-w-0 grid-cols-1 items-start gap-4" + (owner ? " lg:grid-cols-2" : "")
          }
        >
          <div className="grid min-w-0 gap-4">
            {owner && !team && (
              <Panel
                title="AI agents"
                icon="activity"
                actions={link(base + "/herdr-monitoring", "Open AI agents")}
              >
                {agents ? <Agents data={agents} /> : status("agents")}
              </Panel>
            )}
            <Panel title="Time" icon="time" actions={link(base + "/time" + filter, "View time")}>
              {time ? <Time time={time} /> : status("time")}
            </Panel>
          </div>
          {owner && (
            <Panel
              title="Finances"
              icon="clients"
              actions={link(base + "/finances" + filter, "View finances")}
            >
              {finances ? <Finances finance={finances} /> : status("finances")}
            </Panel>
          )}
        </div>
      </Blocks>
    </CurrentProject>
  );
}
