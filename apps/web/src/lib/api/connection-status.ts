import type { ConnectionStatus, GitHubRepositoryState } from "@devws/contracts";
import { useCallback, useEffect, useEffectEvent, useRef } from "react";

export const CONNECTION_CHANGED = "devaxis:connection-changed";
// Back and Forward can reuse a page in the same document. Keep the last
// completed read with that document's account marker, separately for each scope.
export type Snapshot = { time: number; data: ConnectionStatus | null };
export const snapshots = new WeakMap<EventTarget, Map<string | undefined, Snapshot>>();

type Change = { projects: string[]; devices: boolean };
export function connectionsChanged(from: "bar" | "page", projects: string[] = [], devices = false) {
  const marker = document.getElementById("page-account");
  if (!marker) return;
  snapshots.delete(marker);
  marker.dispatchEvent(
    new CustomEvent(CONNECTION_CHANGED, { detail: { from, projects, devices } }),
  );
}

export function useConnectionChange(side: "bar" | "page", handle: (change: Change) => void) {
  const receive = useEffectEvent(handle);
  useEffect(() => {
    const marker = document.getElementById("page-account");
    function changed(event: Event) {
      const change = (event as CustomEvent<Change & { from: string }>).detail;
      if (change.from !== side) receive(change);
    }
    marker?.addEventListener(CONNECTION_CHANGED, changed);
    return () => marker?.removeEventListener(CONNECTION_CHANGED, changed);
  }, [side]);
}

export function repositoryChanged(before: GitHubRepositoryState, after: GitHubRepositoryState) {
  return (
    before.revision !== after.revision ||
    before.status !== after.status ||
    before.name !== after.name ||
    before.verifiedAt !== after.verifiedAt ||
    before.lossReason !== after.lossReason ||
    before.canVerify !== after.canVerify ||
    JSON.stringify(before.capabilities) !== JSON.stringify(after.capabilities)
  );
}

// Keep the last accepted state through loading and failed reads. A read that
// answers the bar establishes a new baseline without echoing the signal.
export function useRepositoryChange(projectId: string, refresh: () => boolean) {
  const last = useRef<GitHubRepositoryState>(undefined);
  useConnectionChange("page", ({ projects }) => {
    if (projects.includes(projectId) && refresh()) last.current = undefined;
  });
  return useCallback((state: GitHubRepositoryState, written = false) => {
    const previous = last.current;
    // A choose reply omits permissions. Its follow-up read fills in the same revision.
    last.current = written ? undefined : state;
    if (previous && repositoryChanged(previous, state)) connectionsChanged("page");
  }, []);
}

export function statusChanges(before: ConnectionStatus, after: ConnectionStatus): Change {
  const prior = new Map(before.github.connections.map((row) => [row.projectId, row]));
  const projects: string[] = [];
  for (const row of after.github.connections) {
    const saved = prior.get(row.projectId);
    prior.delete(row.projectId);
    if (
      !saved ||
      saved.state !== row.state ||
      saved.reason !== row.reason ||
      saved.canCheck !== row.canCheck ||
      saved.verifiedAt !== row.verifiedAt
    )
      projects.push(row.projectId);
  }
  return {
    projects: [...projects, ...prior.keys()],
    devices: JSON.stringify(before.herdr) !== JSON.stringify(after.herdr),
  };
}
