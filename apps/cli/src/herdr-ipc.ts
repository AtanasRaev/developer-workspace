import { lstatSync, realpathSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, normalize } from "node:path";
import { debuglog } from "node:util";
import {
  isObject,
  MAX_REPLY_BYTES,
  readHerdrFrame,
  readHerdrResult,
} from "./herdr-discovery-contract.ts";

export function isLocalPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("/") &&
    value === normalize(value) &&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  );
}

export function isHerdrEndpoint(value: unknown): value is string {
  // Avoid silent Unix socket path truncation on supported systems.
  return isLocalPath(value) && Buffer.byteLength(value) <= 103;
}

export function checkPrivateDirectory(path: string) {
  const uid = process.geteuid?.();
  if (!uid || !isLocalPath(path) || realpathSync(path) !== path) throw new Error();
  const directory = lstatSync(path);
  if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o077) !== 0) {
    throw new Error();
  }
  for (let parent = dirname(path); parent !== path; parent = dirname(path)) {
    const stat = lstatSync(parent);
    if (!stat.isDirectory() || (stat.uid !== 0 && stat.uid !== uid)) throw new Error();
    // A root-owned sticky directory can host a private directory (for example /tmp).
    if ((stat.mode & 0o022) !== 0 && !(stat.uid === 0 && (stat.mode & 0o1000) !== 0)) {
      throw new Error();
    }
    path = parent;
  }
}

export function endpointIdentity(endpoint: string): string {
  try {
    if (!isHerdrEndpoint(endpoint) || debuglog("net").enabled || debuglog("stream").enabled) {
      throw new Error();
    }
    checkPrivateDirectory(dirname(endpoint));
    const stat = lstatSync(endpoint, { bigint: true });
    if (
      !stat.isSocket() ||
      stat.nlink !== 1n ||
      stat.uid !== BigInt(process.geteuid!()) ||
      (stat.mode & 0o7177n) !== 0n
    ) {
      throw new Error();
    }
    return `${stat.dev}:${stat.ino}:${stat.ctimeNs}`;
  } catch {
    throw new Error("HERDR_UNSAFE_ENDPOINT");
  }
}

const lifecycleTypes = ["pane.agent_detected", "pane.moved", "pane.exited", "pane.closed"] as const;
const lifecycleEvents = new Set(lifecycleTypes.map((type) => type.replace(".", "_")));

type Operation = "ping" | "agent.list" | "lifecycle" | readonly string[];
export type HerdrEvent = {
  panes: { workspaceId: string; paneId: string }[];
  identityBoundary: boolean;
};

function eventPane(workspaceId: unknown, paneId: unknown) {
  if (typeof workspaceId !== "string" || typeof paneId !== "string") {
    throw new Error("HERDR_MALFORMED_REPLY");
  }
  return { workspaceId, paneId };
}

function readEvent(line: Buffer, operation: Operation, paneIds: ReadonlySet<string>): HerdrEvent {
  const envelope = readHerdrFrame(line);
  if (isObject(envelope) && isObject(envelope.data) && typeof envelope.event === "string") {
    const { event, data } = envelope;
    if (operation === "lifecycle" && lifecycleEvents.has(event) && data.type === event) {
      if (event === "pane_moved") {
        if (!isObject(data.pane)) throw new Error("HERDR_MALFORMED_REPLY");
        return {
          panes: [
            eventPane(data.previous_workspace_id, data.previous_pane_id),
            eventPane(data.pane.workspace_id, data.pane.pane_id),
          ],
          identityBoundary: true,
        };
      }
      return { panes: [eventPane(data.workspace_id, data.pane_id)], identityBoundary: true };
    }
    if (event === "pane.agent_status_changed" && typeof data.agent_status === "string") {
      const pane = eventPane(data.workspace_id, data.pane_id);
      if (paneIds.has(pane.paneId)) return { panes: [pane], identityBoundary: false };
    }
  }
  // This includes subscription errors such as events_lost.
  throw new Error("HERDR_STREAM_GAP");
}

type Connection = {
  endpoint: string;
  identity: string;
  signal: AbortSignal;
  permitted: () => boolean;
};

const REQUEST_TIMEOUT_MS = 5_000;

export function exchangeHerdr(
  connection: Connection,
  operation: Operation,
  stream?: { event: (event: HerdrEvent) => void; failed: () => void },
): Promise<ReturnType<typeof readHerdrResult>> {
  const { endpoint, identity, signal, permitted } = connection;
  const paneIds = new Set(typeof operation === "string" ? [] : operation);
  const subscriptions =
    operation === "lifecycle"
      ? lifecycleTypes.map((type) => ({ type }))
      : [...paneIds].map((pane_id) => ({ type: "pane.agent_status_changed", pane_id }));
  const method = stream ? "events.subscribe" : operation;
  const id = "connector:1";
  const request = JSON.stringify({ id, method, params: stream ? { subscriptions } : {} }) + "\n";
  if (
    (stream && (subscriptions.length === 0 || subscriptions.length > 256)) ||
    (!stream && method !== "ping" && method !== "agent.list") ||
    [...paneIds].some((pane) => typeof pane !== "string" || !pane) ||
    Buffer.byteLength(request) > MAX_REPLY_BYTES
  ) {
    return Promise.reject(new Error("HERDR_INVALID_REQUEST"));
  }

  return new Promise((resolve, reject) => {
    function check() {
      if (signal.aborted || !permitted()) throw new Error("HERDR_APPROVAL_REQUIRED");
      if (endpointIdentity(endpoint) !== identity) throw new Error("HERDR_ENDPOINT_CHANGED");
    }
    check();
    let socket: ReturnType<typeof createConnection>;
    try {
      socket = createConnection({ path: endpoint });
    } catch {
      throw new Error("HERDR_READ_FAILED");
    }

    let partial = Buffer.alloc(0);
    let acknowledged = false;
    let closed = false;
    const timeout = setTimeout(fail, REQUEST_TIMEOUT_MS);
    const abort = () => close();
    signal.addEventListener("abort", abort, { once: true });
    function close(reason = "HERDR_READ_FAILED") {
      if (closed) return;
      closed = true;
      signal.removeEventListener("abort", abort);
      clearTimeout(timeout);
      socket.destroy();
      if (!acknowledged) reject(new Error(reason));
    }

    function fail(reason = "HERDR_READ_FAILED") {
      if (closed) return;
      close(reason);
      if (acknowledged) stream?.failed();
    }

    socket.once("connect", () => {
      try {
        check();
        socket.write(request);
      } catch {
        fail();
      }
    });
    socket.on("error", () => fail());
    socket.once("close", () => fail());
    socket.once("end", () => fail());
    socket.on("data", (chunk: Buffer) => {
      try {
        for (let offset = 0; offset < chunk.length && !closed;) {
          const newline = chunk.indexOf(10, offset);
          const part = chunk.subarray(offset, newline < 0 ? chunk.length : newline);
          if (partial.length + part.length > MAX_REPLY_BYTES) throw new Error();
          const line = partial.length ? Buffer.concat([partial, part]) : part;
          if (newline < 0) {
            partial = Buffer.from(line);
            break;
          }
          partial = Buffer.alloc(0);
          offset = newline + 1;
          if (acknowledged) {
            stream?.event(readEvent(line, operation, paneIds));
            continue;
          }
          check();
          const result = readHerdrResult(line, id);
          if (
            stream &&
            (result.type !== "subscription_started" || Object.keys(result).length !== 1)
          ) {
            throw new Error("HERDR_STREAM_GAP");
          }
          acknowledged = true;
          clearTimeout(timeout);
          resolve(result);
          if (!stream) close();
        }
      } catch (error) {
        const invalidReply = error instanceof Error && error.message === "HERDR_MALFORMED_REPLY";
        fail(!stream && invalidReply ? "HERDR_MALFORMED_REPLY" : "HERDR_READ_FAILED");
      }
    });
  });
}
