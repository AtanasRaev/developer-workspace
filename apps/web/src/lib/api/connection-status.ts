import type { ConnectionStatus } from "@devws/contracts";

export const CONNECTION_CHANGED = "devaxis:connection-changed";
// Back and Forward can reuse a page in the same document. Keep the last
// completed read with that document's account marker, separately for each scope.
export type Snapshot = { time: number; data: ConnectionStatus | null };
export const snapshots = new WeakMap<EventTarget, Map<string | undefined, Snapshot>>();
