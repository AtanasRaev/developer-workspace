import {
  isHerdrCounter,
  isObject,
  isStringMap,
  readHerdrFrame,
  validSession,
  validTokens,
} from "./herdr-discovery-contract.ts";

// Herdr 0.9.5, schema 1. Validate all defined fields for the subscribed event types.
export const lifecycleTypes = [
  "pane.agent_detected",
  "pane.moved",
  "pane.exited",
  "pane.closed",
] as const;
const lifecycleEvents = new Set(lifecycleTypes.map((type) => type.replace(".", "_")));
const statuses = new Set(["idle", "working", "blocked", "done", "unknown"]);

type Fields = Record<string, unknown>;
type PaneIds = { workspace_id: string; pane_id: string };
export type HerdrEvent = {
  panes: { workspaceId: string; paneId: string }[];
  identityBoundary: boolean;
  exited?: true;
};

function hasPaneIds(data: Fields): data is Fields & PaneIds {
  return typeof data.workspace_id === "string" && typeof data.pane_id === "string";
}

function paneIds(data: PaneIds) {
  return { workspaceId: data.workspace_id, paneId: data.pane_id };
}

function isStatus(value: unknown): boolean {
  return typeof value === "string" && statuses.has(value);
}

function optionalStrings(data: Fields, keys: string[]) {
  return keys.every((key) => data[key] == null || typeof data[key] === "string");
}

function strings(data: Fields, keys: string[]) {
  return keys.every((key) => typeof data[key] === "string");
}

function counters(data: Fields, keys: string[]) {
  return keys.every((key) => isHerdrCounter(data[key]));
}

function optionalMap(value: unknown, validate: (value: unknown) => boolean) {
  return value === undefined || validate(value);
}

function validTab(value: unknown): boolean {
  return (
    value == null ||
    (isObject(value) &&
      strings(value, ["tab_id", "workspace_id", "label"]) &&
      counters(value, ["number", "pane_count"]) &&
      typeof value.focused === "boolean" &&
      isStatus(value.agent_status))
  );
}

function validWorkspace(value: unknown): boolean {
  if (value == null) return true;
  if (!isObject(value)) return false;
  const { worktree } = value;
  return (
    strings(value, ["workspace_id", "active_tab_id", "label"]) &&
    counters(value, ["number", "pane_count", "tab_count"]) &&
    typeof value.focused === "boolean" &&
    isStatus(value.agent_status) &&
    optionalMap(value.tokens, validTokens) &&
    (worktree == null ||
      (isObject(worktree) &&
        strings(worktree, ["repo_key", "repo_name", "repo_root", "checkout_path"]) &&
        typeof worktree.is_linked_worktree === "boolean"))
  );
}

function validPane(value: unknown): value is Fields & PaneIds {
  if (!isObject(value) || !hasPaneIds(value)) return false;
  const { scroll } = value;
  return (
    strings(value, ["tab_id", "terminal_id"]) &&
    optionalStrings(value, [
      "agent",
      "cwd",
      "display_agent",
      "foreground_cwd",
      "label",
      "restore_error",
      "terminal_title",
      "terminal_title_stripped",
      "title",
    ]) &&
    typeof value.focused === "boolean" &&
    isStatus(value.agent_status) &&
    isHerdrCounter(value.revision) &&
    validSession(value.agent_session) &&
    optionalMap(value.state_labels, isStringMap) &&
    optionalMap(value.tokens, validTokens) &&
    (scroll == null ||
      (isObject(scroll) &&
        counters(scroll, ["offset_from_bottom", "max_offset_from_bottom", "viewport_rows"])))
  );
}

function movedPanes(data: Fields): HerdrEvent["panes"] | undefined {
  const { previous_workspace_id, previous_pane_id, previous_tab_id, pane } = data;
  if (
    typeof previous_workspace_id !== "string" ||
    typeof previous_pane_id !== "string" ||
    typeof previous_tab_id !== "string" ||
    !validPane(pane) ||
    !optionalStrings(data, ["closed_tab_id", "closed_workspace_id"]) ||
    !validTab(data.created_tab) ||
    !validWorkspace(data.created_workspace)
  )
    return undefined;
  return [{ workspaceId: previous_workspace_id, paneId: previous_pane_id }, paneIds(pane)];
}

export function readHerdrEvent(
  line: Buffer,
  lifecycle: boolean,
  subscribedPanes: ReadonlySet<string>,
): HerdrEvent {
  const envelope = readHerdrFrame(line);
  if (isObject(envelope) && isObject(envelope.data) && typeof envelope.event === "string") {
    const { event, data } = envelope;
    if (lifecycle && lifecycleEvents.has(event) && data.type === event) {
      if (event === "pane_moved") {
        const panes = movedPanes(data);
        if (panes) return { panes, identityBoundary: true };
      } else if (
        hasPaneIds(data) &&
        (event !== "pane_agent_detected" ||
          (optionalStrings(data, ["agent"]) &&
            (data.final_status == null || isStatus(data.final_status)) &&
            (data.released === undefined || typeof data.released === "boolean")))
      ) {
        return {
          panes: [paneIds(data)],
          identityBoundary: true,
          ...(event === "pane_exited" ? { exited: true as const } : {}),
        };
      }
    }
    if (
      !lifecycle &&
      event === "pane.agent_status_changed" &&
      hasPaneIds(data) &&
      subscribedPanes.has(data.pane_id) &&
      isStatus(data.agent_status) &&
      optionalStrings(data, ["agent", "display_agent", "title"]) &&
      optionalMap(data.state_labels, isStringMap)
    ) {
      return { panes: [paneIds(data)], identityBoundary: false };
    }
  }
  // An invalid, unexpected, or lost event ends stream continuity.
  throw new Error("HERDR_STREAM_GAP");
}
