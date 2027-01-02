"use client";

import { useHydrated } from "@/components/app/use-hydrated";
import type { TeamTimerSnapshot, TimerSnapshot } from "@devws/contracts";
import { hasElapsed, useTimer } from "./use-timer";
import { useElapsed } from "./use-elapsed";
import { Button } from "@/components/ui/button";
import { ProjectMark } from "@/components/ui/project-mark";
import { MutationFeedback, SAVE_NO_SCRIPT } from "../resource-mutation";
import { BillableCheckbox } from "./billable-checkbox";
import { formatDuration } from "./duration";

function Elapsed({ snapshot }: { snapshot: TimerSnapshot }) {
  const seconds = useElapsed(snapshot);
  return <p className="text-sm tabular-nums">Elapsed work {formatDuration(seconds) || "0 s"}</p>;
}

export function ProjectTimer({
  workspaceId,
  projectId,
  archived,
  initial,
  team = false,
  canBill = true,
  overview,
}: {
  workspaceId: string;
  projectId: string;
  archived: boolean;
  initial: TimerSnapshot | TeamTimerSnapshot;
  team?: boolean;
  canBill?: boolean;
  overview?: Parameters<typeof useTimer>[0]["overview"];
}) {
  const {
    snapshot,
    stoppedProjectId,
    reloadAfterArchive,
    pending,
    issue,
    retry,
    execute,
    change,
    disabled: blocked,
    billable,
    setBillable,
  } = useTimer({ workspaceId, initial, canBill, team, overview });
  const disabled = !useHydrated() || blocked;
  const active = snapshot.state !== "idle";
  const otherProject = active && snapshot.projectId !== projectId;
  // A project edit can refresh the display without changing the timer revision.
  const project =
    snapshot.revision === initial.revision && snapshot.projectId === initial.projectId
      ? initial
      : snapshot;
  const projectMark =
    project.projectId && project.projectName ? (
      <ProjectMark
        id={project.projectId}
        name={project.projectName}
        color={project.projectColor}
        icon={project.projectIcon}
      />
    ) : null;
  const projectsPath = `/app/workspaces/${workspaceId}/projects`;
  return (
    <section
      aria-labelledby="project-timer"
      aria-busy={pending}
      className={
        "min-w-0 gap-3 rounded-lg border border-border p-4 " +
        (overview && !active ? "flex flex-wrap items-center justify-between" : "grid")
      }
    >
      <h2 id="project-timer" tabIndex={-1} className="font-semibold">
        Project timer
      </h2>
      {team && (
        <Button
          variant="outline"
          className="w-fit"
          disabled={pending}
          onClick={() => overview?.refresh()}
        >
          Refresh timer
        </Button>
      )}
      <noscript>
        <p className="text-sm">{SAVE_NO_SCRIPT}</p>
      </noscript>
      <p role="status" className="text-sm">
        {active
          ? snapshot.state === "running"
            ? "Timer running"
            : "Timer paused"
          : stoppedProjectId
            ? "Timer stopped"
            : "No unfinished timer"}
        {pending ? ". Checking timer…" : "."}
        {stoppedProjectId && (
          <>
            {" "}
            {stoppedProjectId === projectId ? (
              "Reload the page to check the list."
            ) : (
              <a className="underline" href={`${projectsPath}/${stoppedProjectId}/time-entries`}>
                Open All entries in the other project.
              </a>
            )}
          </>
        )}
      </p>
      {active ? (
        <div className="grid gap-1">
          {otherProject ? (
            <a
              href={`${projectsPath}/${snapshot.projectId}${team ? "" : "/time-entries"}`}
              className="w-fit max-w-full text-sm wrap-anywhere underline underline-offset-4"
            >
              {projectMark}
            </a>
          ) : (
            <p className="text-sm wrap-anywhere">{projectMark}</p>
          )}
          {otherProject ? (
            <p className="text-sm text-muted-foreground">
              Stop this timer before you start another.
            </p>
          ) : null}
          {!team && hasElapsed(snapshot) ? (
            <Elapsed key={`${snapshot.revision}-${snapshot.serverNow}`} snapshot={snapshot} />
          ) : null}
        </div>
      ) : null}
      <MutationFeedback
        issue={issue}
        reloadLabel="Reload timer"
        onReload={() => void execute()}
        pending={pending}
      />
      {reloadAfterArchive && (
        <Button type="button" variant="outline" disabled={pending} onClick={() => void execute()}>
          Reload timer
        </Button>
      )}
      {active && canBill ? (
        <div className="grid gap-1">
          <BillableCheckbox
            checked={retry?.action === "stop" ? retry.billable === true : billable}
            disabled={disabled || retry !== undefined}
            onChange={setBillable}
            describedBy="timer-billing-hint"
          />
          <p id="timer-billing-hint" className="text-sm text-muted-foreground">
            This choice applies to all intervals that Stop timer saves.
          </p>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {retry ? (
          <>
            <Button type="button" disabled={pending} onClick={() => void execute(retry)}>
              Retry timer change
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => void execute()}
            >
              Reload timer
            </Button>
          </>
        ) : active ? (
          <>
            {snapshot.state === "running" ? (
              <Button type="button" disabled={disabled} onClick={() => change("pause")}>
                Pause timer
              </Button>
            ) : (
              <Button type="button" disabled={disabled} onClick={() => change("resume")}>
                Resume timer
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={disabled}
              onClick={() => change("stop")}
            >
              Stop timer
            </Button>
          </>
        ) : !archived ? (
          <Button type="button" disabled={disabled} onClick={() => change("start", { projectId })}>
            Start timer
          </Button>
        ) : null}
      </div>
    </section>
  );
}
