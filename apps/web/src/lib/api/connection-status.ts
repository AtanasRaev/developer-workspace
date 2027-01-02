import type { ConnectionStatus, GitHubRepositoryState } from "@devws/contracts";
import { useEffect, useEffectEvent, useState } from "react";

export const READ_STATUS = "devaxis:read-status";
// Back and Forward can reuse a page in the same document. Keep the last
// completed read with that document's account marker, separately for each scope.
type Snapshot = { time: number; data: ConnectionStatus | null };
export const snapshots = new WeakMap<EventTarget, Map<string | undefined, Snapshot>>();

export function requestStatus() {
  const marker = document.getElementById("page-account");
  if (!marker) return;
  snapshots.delete(marker);
  marker.dispatchEvent(new Event(READ_STATUS));
}

type GitHub = ConnectionStatus["github"];
type Repository = Pick<GitHubRepositoryState, "name" | "status">;
const openProject = new WeakMap<EventTarget, (workspace: string, github: GitHub) => void>();

export function saveStatus(
  marker: EventTarget,
  id: string | undefined,
  data: ConnectionStatus | null,
) {
  const cache = snapshots.get(marker) ?? new Map<string | undefined, Snapshot>();
  cache.set(id, { time: Date.now(), data });
  snapshots.set(marker, cache);
  if (id && data) openProject.get(marker)?.(id, data.github);
}

export function repositoryComparison() {
  let previous: string | undefined;
  const retried = new Set<"bar" | "page">();
  return (
    workspace: string,
    project: string,
    repo: Repository,
    github: GitHub,
    newer: "bar" | "page",
  ) => {
    const row = github.connections.find(
      (r) => r.projectId === project && r.workspaceId === workspace,
    );
    if (!row && github.total > github.connections.length) return;
    const bar = row?.repositoryName ?? null;
    const page = repo.status === "verified" ? repo.name : null;
    const pair = JSON.stringify([workspace, project, page, bar]);
    if (previous !== pair) retried.clear();
    previous = pair;
    if (bar === page) return;
    // The last reply can contain older data. Give each side one retry.
    const older = newer === "bar" ? "page" : "bar";
    if (retried.has(older)) return;
    retried.add(older);
    return older;
  };
}

export function useRepository(
  workspace: string,
  project: string | undefined,
  repo: Repository | undefined,
  refresh: () => void,
) {
  const [compare] = useState(repositoryComparison);
  const reload = useEffectEvent(refresh);
  useEffect(() => {
    const marker = document.getElementById("page-account");
    if (!marker || !project || !repo) return;
    openProject.set(marker, (id, github) => {
      if (id === workspace && compare(id, project, repo, github, "bar") === "page") reload();
    });
    const github = snapshots.get(marker)?.get(workspace)?.data?.github;
    if (github && compare(workspace, project, repo, github, "page") === "bar") requestStatus();
    return () => {
      openProject.delete(marker);
    };
  }, [workspace, project, repo, compare]);
}
