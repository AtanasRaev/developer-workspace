import type { ConnectionStatus } from "@devws/contracts";
import { useEffect, useEffectEvent } from "react";

export const CONNECTION_CHANGED = "devaxis:connection-changed";
// Back and Forward can reuse a page in the same document. Keep the last
// completed read with that document's account marker, separately for each scope.
export type Snapshot = { time: number; data: ConnectionStatus | null };
export const snapshots = new WeakMap<EventTarget, Map<string | undefined, Snapshot>>();

export function connectionsChanged(from: "bar" | "page", projects: string[] = []) {
  const marker = document.getElementById("page-account");
  if (!marker) return;
  snapshots.delete(marker);
  marker.dispatchEvent(new CustomEvent(CONNECTION_CHANGED, { detail: { from, projects } }));
}

export function useConnectionChange(side: "bar" | "page", handle: (projects: string[]) => void) {
  const receive = useEffectEvent(handle);
  useEffect(() => {
    const marker = document.getElementById("page-account");
    function changed(event: Event) {
      const { from, projects } = (event as CustomEvent<{ from: string; projects: string[] }>)
        .detail;
      if (from !== side) receive(projects);
    }
    marker?.addEventListener(CONNECTION_CHANGED, changed);
    return () => marker?.removeEventListener(CONNECTION_CHANGED, changed);
  }, [side]);
}

export function useRepositoryChange(projectId: string | undefined, refresh: () => void) {
  useConnectionChange("page", (projects) => {
    if (projectId && projects.includes(projectId)) refresh();
  });
}

type GitHub = ConnectionStatus["github"];
function repository(row: GitHub["connections"][number]) {
  return row.reason && row.reason !== "permission_missing" ? null : row.repositoryKey;
}

export function statusChanges(before: GitHub, after: GitHub) {
  const prior = new Map(before.connections.map((row) => [row.projectId, row]));
  const projects: string[] = [];
  for (const row of after.connections) {
    const saved = prior.get(row.projectId);
    prior.delete(row.projectId);
    // A row outside the list limit does not prove a disconnect or a new connection.
    if (saved ? repository(saved) !== repository(row) : before.total <= before.connections.length)
      projects.push(row.projectId);
  }
  if (after.total <= after.connections.length) projects.push(...prior.keys());
  return projects;
}
