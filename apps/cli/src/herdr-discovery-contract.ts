// Subset of the Herdr 0.9.5 socket schema (schema version 1).
// The schema version belongs to the schema document. Pong carries the server version and protocol.
const SERVER_VERSION = "0.9.5";
const PROTOCOL = 22;
export const MAX_REPLY_BYTES = 256 * 1024;
const MAX_AGENTS = 256;
const MAX_UINT64 = "18446744073709551615";
const VALID_COUNTER = Symbol("valid Herdr counter");
const counterKeys = new Set([
  "revision",
  "completion_seq",
  "state_change_seq",
  "number",
  "pane_count",
  "tab_count",
  "offset_from_bottom",
  "max_offset_from_bottom",
  "viewport_rows",
]);

const decoder = new TextDecoder("utf-8", { fatal: true });

type JsonObject = Record<string, unknown>;
export type InventoryAgent = JsonObject & {
  workspace_id: string;
  pane_id: string;
  terminal_id: string;
  agent_status: string;
  agent_session?: { source: string; agent: string; kind: "id" | "path"; value: string } | null;
};

export function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isUint(value: unknown, max: number): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}

function validateCounter(key: string, value: unknown, context?: { source?: string }): unknown {
  if (typeof value !== "number") return value;
  if (!counterKeys.has(key)) return value;

  const source = context?.source ?? "";
  // Node 24 supplies the original token. Compare equal-length digit strings without rounding.
  return /^(0|[1-9][0-9]{0,19})$/.test(source) &&
    (source.length < MAX_UINT64.length || source <= MAX_UINT64)
    ? VALID_COUNTER
    : value;
}

function malformed(): never {
  throw new Error("HERDR_MALFORMED_REPLY");
}

export function readHerdrFrame(reply: Uint8Array): unknown {
  if (!(reply instanceof Uint8Array)) malformed();
  if (reply.byteLength > MAX_REPLY_BYTES) throw new Error("HERDR_REPLY_TOO_LARGE");

  try {
    return JSON.parse(decoder.decode(reply), validateCounter) as unknown;
  } catch {
    malformed();
  }
}

export function readHerdrResult(reply: Uint8Array, id: string): JsonObject {
  const envelope = readHerdrFrame(reply);
  if (
    isObject(envelope) &&
    envelope.id === id &&
    !("result" in envelope) &&
    isObject(envelope.error) &&
    typeof envelope.error.code === "string" &&
    typeof envelope.error.message === "string"
  ) {
    throw new Error("HERDR_PROVIDER_ERROR");
  }
  if (
    !isObject(envelope) ||
    envelope.id !== id ||
    !isObject(envelope.result) ||
    Object.keys(envelope).length !== 2
  ) {
    malformed();
  }
  return envelope.result;
}

export function parsePong(pong: JsonObject): void {
  const { type, version, protocol, capabilities } = pong;
  if (
    type !== "pong" ||
    typeof version !== "string" ||
    !isUint(protocol, 2 ** 32 - 1) ||
    !validCapabilities(capabilities)
  ) {
    malformed();
  }
  if (version !== SERVER_VERSION || protocol !== PROTOCOL) {
    throw new Error("HERDR_UNSUPPORTED_VERSION");
  }
}

function validCapabilities(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (!isObject(value) || typeof value.live_handoff !== "boolean") return false;
  const generation = value.endpoint_protocol_generation;
  return (
    (generation === undefined || generation === null || isUint(generation, 2 ** 32 - 1)) &&
    ["detached_server_daemon", "health_check", "ssh_agent_registration", "surface_interest"].every(
      (key) => value[key] === undefined || typeof value[key] === "boolean",
    )
  );
}

export function parseAgentList(result: JsonObject): InventoryAgent[] {
  const { type, agents } = result;
  if (type !== "agent_list" || !Array.isArray(agents)) malformed();
  if (agents.length > MAX_AGENTS) throw new Error("HERDR_TOO_MANY_AGENTS");
  if (!agents.every(isInventoryAgent)) malformed();
  return agents;
}

function isInventoryAgent(value: unknown): value is InventoryAgent {
  if (!isObject(value)) return false;
  const {
    workspace_id,
    agent_status,
    focused,
    revision,
    completion_seq,
    state_change_seq,
    agent_session,
    state_labels,
    tokens,
  } = value;
  // An unrecognized status string is uncertainty. A missing or wrongly typed status is malformed.
  return (
    typeof workspace_id === "string" &&
    typeof agent_status === "string" &&
    ["terminal_id", "tab_id", "pane_id"].every((key) => typeof value[key] === "string") &&
    typeof focused === "boolean" &&
    revision === VALID_COUNTER &&
    (completion_seq === undefined || completion_seq === null || completion_seq === VALID_COUNTER) &&
    (state_change_seq === undefined || state_change_seq === VALID_COUNTER) &&
    ["interactive_ready", "launch_pending", "screen_detection_skipped"].every(
      (key) => value[key] === undefined || typeof value[key] === "boolean",
    ) &&
    [
      "agent",
      "cwd",
      "display_agent",
      "foreground_cwd",
      "name",
      "terminal_title",
      "terminal_title_stripped",
      "title",
    ].every(
      (key) => value[key] === undefined || value[key] === null || typeof value[key] === "string",
    ) &&
    validSession(agent_session) &&
    (state_labels === undefined || isStringMap(state_labels)) &&
    (tokens === undefined || validTokens(tokens))
  );
}

export function validSession(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (isObject(value) &&
      (value.kind === "id" || value.kind === "path") &&
      ["source", "agent", "value"].every((key) => typeof value[key] === "string"))
  );
}

export function isStringMap(value: unknown): value is Record<string, string> {
  return isObject(value) && Object.values(value).every((item) => typeof item === "string");
}

export function validTokens(value: unknown): boolean {
  if (!isStringMap(value)) return false;
  const keys = Object.keys(value);
  return keys.length <= 32 && keys.every((key) => /^[A-Za-z0-9_-]{1,32}$/.test(key));
}

export function isHerdrCounter(value: unknown): boolean {
  return value === VALID_COUNTER;
}
