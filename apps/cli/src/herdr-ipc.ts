import { lstatSync, realpathSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname, normalize } from "node:path";
import { debuglog } from "node:util";
import { MAX_REPLY_BYTES, readHerdrResult } from "./herdr-discovery-contract.ts";
import { lifecycleTypes, readHerdrEvent, type HerdrEvent } from "./herdr-event-contract.ts";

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

type Operation = "ping" | "agent.list" | "lifecycle" | readonly string[];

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
  stream?: { event: (event: HerdrEvent) => void; failed: (error?: unknown) => void },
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

    function fail(reason = "HERDR_READ_FAILED", error?: unknown) {
      if (closed) return;
      close(reason);
      if (acknowledged) stream?.failed(error);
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
            stream?.event(readHerdrEvent(line, operation === "lifecycle", paneIds));
            continue;
          }
          check();
          const result = readHerdrResult(line, id);
          if (
            stream &&
            (result.type !== "subscription_started" || Object.keys(result).length !== 1)
          ) {
            throw new Error("HERDR_MALFORMED_REPLY");
          }
          acknowledged = true;
          clearTimeout(timeout);
          resolve(result);
          if (!stream) close();
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : undefined;
        if (reason === "HERDR_MALFORMED_REPLY" || reason === "HERDR_PROVIDER_ERROR") fail(reason);
        else fail(undefined, error);
      }
    });
  });
}
