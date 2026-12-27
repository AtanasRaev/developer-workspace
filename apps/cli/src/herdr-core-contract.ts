import { matchProject, type ProjectMap } from "./herdr-project-rules.ts";
import { classify, shells } from "./herdr-proof.ts";
import { createHmac, randomBytes } from "node:crypto";
import type { AgentStatus, AgentType } from "./agent-observation.ts";
import { CliError } from "./error.ts";
import { isObject } from "./herdr-discovery-contract.ts";

// Subset of the herdr-core 0.1.23 API, protocol generation 1.
const GENERATION = 1;
export const MAX_TERMINALS = 512;

const methods = ["hello", "terminal.list", "events.subscribe"] as const;
export type CoreMethod = (typeof methods)[number];

// Status.state is the word of the program. herdr-core permits only these words.
const statuses = new Map<string, AgentStatus>([
  ["idle", "idle"],
  ["working", "working"],
  ["blocked", "blocked"],
  ["done", "done"],
  // Devaxis has no error state yet.
  ["error", "unknown"],
]);
const agentTypes = new Map<string, AgentType>([
  ["claude", "claude"],
  ["claude-code", "claude"],
  ["codex", "codex"],
  ["opencode", "opencode"],
  ["pi", "pi"],
]);
// These events cannot change a reading.
const ignoredEvents = new Set(["title", "labels", "size", "doc"]);
// address(u32::MAX) in herdr-core 0.1.23. At equal lengths the symbols sort in counter order.
const MAX_ADDRESS = "t6kf3jk5";
function isLocalAddress(address: string) {
  return (
    /^t[1-9][0-9b-df-hj-kmnp-tv-z]{0,6}$/.test(address) &&
    (address.length < MAX_ADDRESS.length || address <= MAX_ADDRESS)
  );
}

const decoder = new TextDecoder("utf-8", { fatal: true });

/** Each message is a fixed text. It never contains data from herdr-core. */
export class CoreReadError extends CliError {
  /** A lost connection. A later connection can continue the reading. */
  readonly gap: boolean;
  constructor(message: string, gap = false) {
    super(message);
    this.gap = gap;
  }
}

function unusable(): never {
  throw new CoreReadError("The herdr-core data has an unusable shape. The reading stopped.");
}

/** herdr-core also accepts control commands. Only this function makes a request. */
export function encodeCoreRequest(id: number, method: string, params: object = {}): string {
  if (!methods.some((known) => known === method) || Reflect.ownKeys(params).length) {
    throw new CoreReadError("This herdr-core request is not permitted.");
  }
  return JSON.stringify({ jsonrpc: "2.0", id, method, params: {} }) + "\n";
}

function parseMessage(line: Uint8Array) {
  let message: unknown;
  try {
    message = JSON.parse(decoder.decode(line));
  } catch {
    // The parser error can contain a part of the line.
    unusable();
  }
  if (!isObject(message) || message.jsonrpc !== "2.0") unusable();
  return message;
}

function unsupportedGeneration(): never {
  throw new CoreReadError(
    `This herdr-core has an unsupported protocol generation. Only generation ${GENERATION} is supported. The reading stopped.`,
  );
}

export function readCoreReply(line: Uint8Array, id: number) {
  const message = parseMessage(line);
  if (message.id !== id) unusable();
  if (isObject(message.error) && !("result" in message)) {
    if (isObject(message.error.data) && message.error.data.kind === "unsupported_generation") {
      unsupportedGeneration();
    }
    throw new CoreReadError("herdr-core refused a read request. The reading stopped.");
  }
  if (!isObject(message.result) || "error" in message) unusable();
  return message.result;
}

export type CoreNotification = "change" | "missed" | "none";

/** A local exit ends continuity. Only a fresh list can supply a reading. */
export function readCoreNotification(
  line: Uint8Array,
  exited?: (address: string) => void,
): CoreNotification {
  const { id, method, params } = parseMessage(line);
  if (id !== undefined) unusable();
  if (method === "heartbeat") return "none";
  if (method === "missed") return "missed";
  if (method !== "event" || !isObject(params) || typeof params.type !== "string") unusable();
  if (
    (params.type === "finished" || params.type === "exit") &&
    typeof params.terminal === "string" &&
    isLocalAddress(params.terminal)
  )
    exited?.(params.terminal);
  return ignoredEvents.has(params.type) ? "none" : "change";
}

export function readCoreId({ generation, core }: Record<string, unknown>): string {
  if (typeof generation !== "number") unusable();
  if (generation !== GENERATION) unsupportedGeneration();
  if (!isObject(core) || typeof core.id !== "string" || !core.id) unusable();
  return core.id;
}

/** `slot` and `session` are keyed hashes. They stay on the device. */
export type CoreReading = Readonly<{
  slot: string;
  /** Null if the running process cannot be proven. */
  session: string | null;
  source?: string;
  /** Temporary client identity. Only the report owner survives a restart. */
  client?: string;
  agentType: AgentType;
  status: AgentStatus;
  since: string;
}>;

export type CoreInventory = Readonly<{
  readings: readonly CoreReading[];
  proposals?: ReadonlyMap<string, string>;
  leftOut: Readonly<{
    otherMachine: number;
    finished: number;
    neverReported: number;
    noCurrentStatus: number;
  }>;
}>;

export function coreSlot(key: Uint8Array, coreId: string, address: string) {
  return createHmac("sha256", key)
    .update(JSON.stringify([coreId, address]))
    .digest("hex");
}

// Private names and their last complete proof stay in memory during a slow lookup.
type PrivateProgram = {
  pid: number;
  name: string;
  proof?: { key: string; token: string };
};

export type CoreKeys = {
  projects?: ProjectMap;
  finished?: (slot: string) => void;
  coreId: string;
  key: Uint8Array;
  now?: () => number;
  rolledBack?: boolean;
  owners: Map<string, { time: number; session: string; local?: PrivateProgram }>;
  processStart: (pid: number) => string | undefined;
};

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

// herdr-core 0.1.23 foreground.rs, shell_root. Also exclude nested interactive shells.
function interactiveShell({ name, argv }: Record<string, unknown>) {
  if (
    typeof name !== "string" ||
    !Array.isArray(argv) ||
    !argv.every((arg: unknown) => typeof arg === "string")
  )
    unusable();
  const program = name || argv[0] || "";
  const shell = program.slice(program.lastIndexOf("/") + 1);
  if (!shells.has(shell)) return false;
  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i]!;
    // Unlike herdr-core, skip startup option values before looking for a script.
    if (shell === "bash" && (arg === "--rcfile" || arg === "--init-file")) {
      i++;
      continue;
    }
    if (shell === "fish") {
      if (arg === "--") return i === argv.length - 1;
      // -C can follow other flags and take its value in the same argument.
      const init = /^-[hPilNnv]*C(.*)$/s.exec(arg);
      if (arg === "--init-command" || init?.[1] === "") i++;
      if (init) continue;
    }
    if (
      !/^[-+]/.test(arg) ||
      /^--commands?(?:=|$)/.test(arg) ||
      (arg.startsWith("-") && !arg.startsWith("--") && arg.includes("c"))
    )
      return false;
  }
  return true;
}

/** Keeps only the fields of CoreInventory. All other data ends here. */
export function readCoreTerminals(
  { terminals, hidden_finished }: Record<string, unknown>,
  { coreId, key, owners, processStart, finished, projects, now = Date.now, rolledBack }: CoreKeys,
): CoreInventory {
  if (!Array.isArray(terminals) || !isCount(hidden_finished)) unusable();
  if (terminals.length > MAX_TERMINALS) {
    throw new CoreReadError(
      `herdr-core has more than ${MAX_TERMINALS} terminals. The reading stopped.`,
    );
  }
  const hash = (...values: string[]) =>
    createHmac("sha256", key).update(JSON.stringify(values)).digest("base64url");
  const leftOut = {
    otherMachine: 0,
    finished: hidden_finished,
    neverReported: 0,
    noCurrentStatus: 0,
  };
  const readings: CoreReading[] = [];
  const proposals = new Map<string, string>();
  const addresses = new Set<string>();
  for (const terminal of terminals as unknown[]) {
    if (!isObject(terminal) || typeof terminal.address !== "string") unusable();
    const { address, state, reported = false, status, status_ms, foreground } = terminal;
    if (address.includes("/")) {
      leftOut.otherMachine++;
      continue;
    }
    if (!isLocalAddress(address) || addresses.has(address)) unusable();
    addresses.add(address);
    const slot = finished ? coreSlot(key, coreId, address) : hash("slot", coreId, address);
    if (state === "finished") {
      finished?.(slot);
      leftOut.finished++;
      continue;
    }
    if (state !== "live" || typeof reported !== "boolean") unusable();
    if (projects) {
      const id = matchProject(projects, terminal, reported && status != null);
      if (id) proposals.set(slot, id);
    }
    if (status === undefined || status === null) {
      if (reported) leftOut.noCurrentStatus++;
      else leftOut.neverReported++;
      continue;
    }
    if (!reported || !isObject(status) || typeof status.state !== "string") unusable();
    const mapped = statuses.get(status.state);
    if (!mapped) {
      throw new CoreReadError("herdr-core reported an unknown state. The reading stopped.");
    }
    const { app = "" } = status;
    if (typeof app !== "string") unusable();
    if (!isCount(status_ms) || Number.isNaN(new Date(status_ms).getTime())) unusable();
    const source = hash("source", slot, app);
    let session: string | null = null;
    const type = agentTypes.get(app) ?? "unknown";
    let client: string | undefined;
    const owner = owners.get(source);
    const fresh =
      !owner ||
      status_ms > owner.time ||
      (status_ms !== owner.time && (rolledBack || owner.time > now()));
    if (foreground !== undefined && foreground !== null) {
      if (!isObject(foreground) || !isCount(foreground.pid) || !foreground.pid) unusable();
      const shell = interactiveShell(foreground);
      const start = shell && !finished ? undefined : processStart(foreground.pid);
      const { level, program, privateName } = finished
        ? classify(type, foreground.name as string, foreground.argv as string[], start)
        : { level: "process", program: "" };
      const local: PrivateProgram | undefined =
        privateName === undefined
          ? undefined
          : owner?.local?.name === privateName && owner.local.pid === foreground.pid
            ? owner.local
            : { name: privateName, pid: foreground.pid };
      // Reserve each fresh report for the program visible at that time.
      const waiting = () => hash("waiting", source, String(foreground.pid), program);
      if (finished && fresh && !start) {
        owners.set(source, {
          time: status_ms,
          session: waiting(),
          ...(local ? { local } : {}),
        });
      }
      if (start) {
        const processKey = hash(
          "session",
          slot,
          app,
          String(foreground.pid),
          start,
          level,
          program,
        );
        // Keep arbitrary names out of fingerprints and the journal. After restart
        // the random owner token alone cannot establish a match.
        const proof =
          local === undefined
            ? processKey
            : local.proof?.key === processKey
              ? local.proof.token
              : randomBytes(32).toString("base64url");
        // A foreground change alone cannot transfer the last report to another process.
        if (
          fresh ||
          owner.session === proof ||
          (finished &&
            status_ms === owner.time &&
            owner.local === local &&
            owner.session === waiting())
        ) {
          if (local) local.proof = { key: processKey, token: proof };
          owners.set(source, { time: status_ms, session: proof, ...(local ? { local } : {}) });
          if (level === "occupant") client = proof;
          else session = proof;
        }
      }
    } else if (finished && fresh) {
      // Keep the owner or reservation through a missing foreground.
      if (owner) owner.time = status_ms;
      else owners.set(source, { time: status_ms, session: randomBytes(32).toString("base64url") });
    }
    readings.push({
      slot,
      session,
      ...(finished ? { source } : {}),
      ...(client ? { client } : {}),
      agentType: type,
      status: mapped,
      since: new Date(status_ms).toISOString(),
    });
  }
  // The random key sets the order, so the order does not show the addresses.
  readings.sort((a, b) => (a.slot < b.slot ? -1 : 1));
  return { readings, leftOut, ...(proposals.size ? { proposals } : {}) };
}
