import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  HERDR_MAX_BATCH,
  HerdrId,
  HerdrProvider,
  HerdrSlotId,
  herdrAgentTypes,
  HerdrSubmissionInput,
  HERDR_MAX_BODY_BYTES,
} from "@devws/contracts/herdr-values";
import type { AgentStatus, AgentType, Provider } from "./agent-observation.ts";
import { CliError } from "./error.ts";
import { MAX_TERMINALS, type CoreKeys, type CoreReading } from "./herdr-core-contract.ts";
import type { HerdrLocalState } from "./herdr-local-state.ts";

type Run = {
  slotId: string;
  agentSessionId: string;
  agentType: AgentType;
  proof: string | null;
  source?: string;
};
type Update = { open: Run[]; stored: number; boot: string | null };
type Pending = { body: string; approvalId: string; after?: Update };
type Ledger = Update & {
  finished: string[];
  reports: { boot: string | null; entries: { source: string; session: string; time: number }[] };
  binding: string;
  key: string;
  provider: Provider;
  minimum: number;
  pending?: Pending;
  mode: "checking" | "durable" | "legacy" | "unapproved";
};
export class SessionError extends CliError {}
export class SessionWriteError extends SessionError {}
const lost =
  "The session key or session map is missing or damaged. Enroll a new device and use a new state directory.";
const full =
  "The device has 65,536 stored sessions. Continue with known open runs or enroll a new device.";
const occupied = "All 256 session slots are in use. Confirm exits or enroll a new device.";

export function bindingFor(server: string, deviceId: string) {
  return createHash("sha256")
    .update(JSON.stringify([server, deviceId]))
    .digest("hex");
}
function fingerprint(key: string) {
  return createHash("sha256").update(key).digest("base64url");
}
function seal(data: Ledger) {
  return createHmac("sha256", Buffer.from(data.key, "hex"))
    .update(JSON.stringify(data))
    .digest("hex");
}
function fields(value: object, names: string[]) {
  return Object.keys(value).every((key) => names.includes(key));
}
function digest(value: unknown) {
  return typeof value === "string" && /^[A-Za-z0-9_-]{43}$/.test(value);
}
function timestamp(value: unknown) {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= 8640000000000000
  );
}
const mapFields = ["open", "stored", "boot"];
function validMap({ open, stored, boot }: Update, provider: Provider) {
  if (
    !Array.isArray(open) ||
    open.length > HERDR_MAX_BATCH ||
    !Number.isInteger(stored) ||
    stored < open.length ||
    stored > 65536 ||
    !(boot === null || digest(boot)) ||
    new Set(open.map((r) => r.slotId)).size !== open.length ||
    new Set(open.map((r) => r.agentSessionId)).size !== open.length
  )
    return false;
  return open.every((run) => {
    if (
      !HerdrSlotId.safeParse(run.slotId).success ||
      !HerdrId.safeParse(run.agentSessionId).success ||
      !herdrAgentTypes.includes(run.agentType)
    )
      return false;
    const keys = ["slotId", "agentSessionId", "agentType", "proof"];
    if (provider === "herdr") return run.proof === null && fields(run, keys);
    return (
      fields(run, [...keys, "source"]) &&
      digest(run.source) &&
      (run.proof === null || (boot !== null && digest(run.proof)))
    );
  });
}

function validReports({ reports, provider }: Ledger) {
  const { boot, entries } = reports;
  return (
    fields(reports, ["boot", "entries"]) &&
    (boot === null || (provider === "herdr-core" && digest(boot))) &&
    Array.isArray(entries) &&
    entries.length <= (boot === null ? 0 : MAX_TERMINALS + 2 * HERDR_MAX_BATCH) &&
    new Set(entries.map((r) => r.source)).size === entries.length &&
    entries.every(
      (r) =>
        fields(r, ["source", "session", "time"]) &&
        digest(r.source) &&
        digest(r.session) &&
        timestamp(r.time),
    )
  );
}

function validLedger(data: Ledger) {
  if (
    !fields(data, [
      ...mapFields,
      "reports",
      "finished",
      "binding",
      "key",
      "provider",
      "minimum",
      "pending",
      "mode",
    ]) ||
    !HerdrSlotId.safeParse(data.binding).success ||
    !HerdrSlotId.safeParse(data.key).success ||
    !HerdrProvider.safeParse(data.provider).success ||
    !timestamp(data.minimum) ||
    !["checking", "durable", "legacy", "unapproved"].includes(data.mode) ||
    !Array.isArray(data.finished) ||
    new Set(data.finished).size !== data.finished.length ||
    !validReports(data) ||
    !validMap(data, data.provider)
  )
    return false;
  if (data.pending === undefined) return validEnds(data);
  if (
    !fields(data.pending, ["approvalId", "body", "after"]) ||
    !HerdrId.safeParse(data.pending.approvalId).success
  )
    return false;
  const { body, after } = data.pending;
  if (typeof body !== "string" || Buffer.byteLength(body) > HERDR_MAX_BODY_BYTES) return false;
  const input = HerdrSubmissionInput.parse(JSON.parse(body));
  if (input.kind === "baseline") {
    if (
      !input.durableSessions ||
      !input.endedSessionIds ||
      !after ||
      !fields(after, mapFields) ||
      !validMap(after, data.provider)
    )
      return false;
    const ends = new Set(input.endedSessionIds);
    const kept = data.open.filter((run) => !ends.has(run.agentSessionId));
    if (
      kept.length + ends.size !== data.open.length ||
      after.stored !== data.stored + after.open.length - kept.length ||
      after.open.some((r) => ends.has(r.agentSessionId)) ||
      kept.some(
        (r) =>
          !after.open.some((n) => matches(n, r) && n.source === r.source && n.proof === r.proof),
      ) ||
      after.open.some(
        (r) => !kept.some((n) => matches(n, r)) && !input.observations.some((n) => matches(n, r)),
      ) ||
      new Set(input.observations.map((o) => o.slotId)).size !== input.observations.length
    )
      return false;
  } else if (after !== undefined || input.kind === "gap") return false;
  if (!validEnds(data)) return false;
  const map = after ?? data;
  return (
    input.kind === "heartbeat" ||
    input.observations.every(
      (o) => o.provider === data.provider && map.open.some((r) => matches(o, r)),
    )
  );
}

function validEnds(data: Ledger) {
  const possible = new Set(
    [...data.open, ...(data.pending?.after?.open ?? [])].map((r) => r.agentSessionId),
  );
  return data.finished.every((id) => possible.has(id));
}

// A withdrawn or rejected baseline cannot supply an ID for a confirmed end.
function clearPending(data: Ledger) {
  delete data.pending;
  data.finished = data.finished.filter((id) => data.open.some((r) => r.agentSessionId === id));
}

function matches(a: { slotId?: string; agentSessionId: string; agentType: AgentType }, b: Run) {
  return (
    a.slotId === b.slotId && a.agentSessionId === b.agentSessionId && a.agentType === b.agentType
  );
}

function read(state: HerdrLocalState) {
  try {
    const file = state.readSessions() as { data: Ledger; check: string } | undefined;
    if (file === undefined) {
      if (state.sessionPin() !== undefined) throw new SessionError(lost);
      return;
    }
    const { data, check } = file;
    if (!fields(file, ["data", "check"]) || !validLedger(data) || check !== seal(data))
      throw new Error();
    const pin = state.sessionPin();
    if (pin !== undefined && pin !== fingerprint(data.key)) throw new SessionError(lost);
    return data;
  } catch {
    throw new SessionError(lost);
  }
}
export function sessionStatus(state: HerdrLocalState) {
  const data = read(state);
  if (!data || data.mode === "unapproved")
    return "Legacy mode. No local approval for durable sessions.";
  if (data.mode === "legacy") return "Legacy mode. The server did not confirm support.";
  if (data.mode === "checking") return "Legacy mode. Waiting for the server check.";
  if (data.stored >= 65536) return "Durable mode. " + full;
  if (data.open.length >= HERDR_MAX_BATCH) return "Durable mode. " + occupied;
  return "Durable mode. Local approval and server support confirmed.";
}

export function bootIdentity() {
  try {
    const id = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    if (/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) return fingerprint(id);
  } catch {
    /* No proof. */
  }
  return null;
}

type Approval = NonNullable<ReturnType<HerdrLocalState["approval"]>>;
function saveSessions(state: HerdrLocalState, data: Ledger, check: string, approval: Approval) {
  try {
    state.writeSessions({ data, check }, approval);
  } catch {
    throw new SessionWriteError(
      "Cannot save the session journal (HERDR_LOCAL_STATE_UNAVAILABLE). Check free space and write permission for the state directory.",
    );
  }
}

export class Sessions {
  readonly #state: HerdrLocalState;
  readonly #data: Ledger;
  #check: string;
  readonly #boot: string | null;
  // Temporary evidence lives for one uninterrupted series of inventories.
  readonly #temporary = new Map<string, { client: string; type: AgentType; id: string }>();
  readonly #provisional = new Map<string, Run>();
  #continued = false;
  #sources?: Set<string | undefined>;
  readonly #sent = new Map<string, AgentStatus>();
  readonly #retry = new Set<string>();
  readonly #present = new Map<string, Run>();
  readonly owners: CoreKeys["owners"] = new Map();
  constructor(
    state: HerdrLocalState,
    binding: string,
    provider: Provider,
    expected: string,
    boot = bootIdentity(),
  ) {
    const data = read(state);
    if (
      !data ||
      data.binding !== binding ||
      data.provider !== provider ||
      fingerprint(data.key) !== expected
    )
      throw new SessionError(lost);
    this.#state = state;
    this.#check = seal(data);
    this.#data = data;
    this.#boot = boot;
    if (boot && boot === data.reports.boot)
      for (const { source, session, time } of data.reports.entries)
        this.owners.set(source, { session, time });
  }
  static withoutApproval(state: HerdrLocalState, approval: Approval) {
    const data = read(state);
    if (!data || data.mode === "unapproved") return;
    data.mode = "unapproved";
    clearPending(data);
    saveSessions(state, data, seal(data), approval);
  }
  static approve(state: HerdrLocalState, binding: string, provider: Provider) {
    const previous = read(state);
    if (previous) {
      if (previous.binding !== binding || previous.provider !== provider)
        throw new SessionError(lost);
      return state.pinSessions(fingerprint(previous.key));
    }
    const data: Ledger = {
      key: randomBytes(32).toString("hex"),
      binding,
      provider,
      open: [],
      finished: [],
      reports: { boot: null, entries: [] },
      stored: 0,
      boot: null,
      minimum: 0,
      mode: "checking",
    };
    state.writeSessions({ data, check: seal(data) });
    return state.pinSessions(fingerprint(data.key));
  }
  get key() {
    return Buffer.from(this.#data.key, "hex");
  }
  get pending() {
    return this.#data.pending;
  }
  get minimum() {
    return this.#data.minimum;
  }
  #save(approval: Approval) {
    if (this.#sources) {
      const sources = new Set(this.#sources);
      for (const r of [...this.#data.open, ...(this.pending?.after?.open ?? [])])
        sources.add(r.source);
      for (const key of this.owners.keys()) if (!sources.has(key)) this.owners.delete(key);
    }
    if (this.#data.provider === "herdr-core" && this.#boot) {
      // Only fixed proofs or opaque tokens enter the file. A private name
      // can be compared only in this process.
      this.#data.reports = {
        boot: this.#boot,
        entries: Array.from(this.owners, ([source, { session, time }]) => ({
          source,
          session,
          time,
        })),
      };
    }
    this.#write(approval);
  }
  #write(approval: Approval) {
    const check = seal(this.#data);
    if (check === this.#check) return;
    const previous = read(this.#state);
    if (!previous || seal(previous) !== this.#check) throw new SessionError(lost);
    saveSessions(this.#state, this.#data, check, approval);
    this.#check = check;
  }
  mode(approval: Approval, mode: Ledger["mode"]) {
    this.#data.mode = mode;
    this.#save(approval);
  }
  uncertain({ session, client, slot }: CoreReading) {
    return (
      (!session && !client) ||
      (!this.#boot && !!this.#data.boot && this.#data.open.some((run) => run.slotId === slot))
    );
  }
  rememberReports(approval: Approval, readings?: readonly CoreReading[]) {
    // A pending baseline may already have reached intake. Keep both sets of
    // open sources, even when a third process made the most recent report.
    if (readings) this.#sources = new Set(readings.map((r) => r.source));
    this.#save(approval);
  }
  startInventory() {
    this.#continued = false;
    for (const slot of this.#temporary.keys())
      if (!this.#present.has(slot) && !this.#retry.has(slot)) this.forget(slot);
    this.#retry.clear();
    this.#present.clear();
  }
  retry(slot: string, hold = false) {
    this.#retry.add(slot);
    if (!hold) return;
    const run = this.#data.open.find((row) => row.slotId === slot);
    if (!run || this.#data.finished.includes(run.agentSessionId)) return;
    const { slotId, agentSessionId, agentType } = run;
    const status = this.#sent.get(agentSessionId);
    if (!status) return;
    this.#continued = true;
    this.#present.set(slot, run);
    return { slotId, agentSessionId, agentType, status };
  }
  forget(slot: string) {
    this.#temporary.delete(slot);
  }
  get usesContinuity() {
    return this.#continued;
  }
  interrupt() {
    this.#temporary.clear();
    this.#sent.clear();
  }
  finish(slot: string, approval?: Approval) {
    this.#provisional.delete(slot);
    this.forget(slot);
    // An event can arrive between attempts, before the next list. Save the
    // end against the possible IDs without changing the staged request.
    const count = this.#data.finished.length;
    for (const run of [...this.#data.open, ...(this.pending?.after?.open ?? [])])
      if (run.slotId === slot && !this.#data.finished.includes(run.agentSessionId))
        this.#data.finished.push(run.agentSessionId);
    if (approval && this.#data.finished.length !== count) this.#write(approval);
  }
  terminal(id: string) {
    return createHmac("sha256", this.key)
      .update(JSON.stringify([id]))
      .digest("hex");
  }
  identify({
    slot,
    session,
    agentType,
    source,
    client,
  }: Pick<CoreReading, "slot" | "session" | "agentType" | "source" | "since" | "client">) {
    if (this.#present.has(slot))
      throw new SessionError("Duplicate terminal slots. Check the local provider.");
    const proof = this.#boot ? session : null;
    const match = (run: Run) =>
      run.slotId === slot &&
      run.proof === proof &&
      run.agentType === agentType &&
      !this.#data.finished.includes(run.agentSessionId);
    const pending = this.pending?.after;
    const provisional = this.#provisional.get(slot);
    const same =
      proof &&
      ((provisional && match(provisional) ? provisional : undefined) ??
        (pending?.boot === this.#boot ? pending.open.find(match) : undefined) ??
        (this.#data.boot === this.#boot ? this.#data.open.find(match) : undefined));
    const temporary = this.#temporary.get(slot);
    const identity = client ?? session ?? source ?? "";
    const continued = !proof && temporary?.type === agentType && temporary.client === identity;
    this.#continued ||= continued;
    const agentSessionId = same ? same.agentSessionId : continued ? temporary.id : randomUUID();
    if (proof) this.forget(slot);
    else this.#temporary.set(slot, { client: identity, type: agentType, id: agentSessionId });
    const run = {
      slotId: slot,
      agentSessionId,
      agentType,
      proof,
      source,
    };
    this.#present.set(slot, run);
    if (proof && !same) this.#provisional.set(slot, run);
    return { slotId: slot, agentSessionId };
  }
  accepted(id: string) {
    return this.#data.open.some((run) => run.agentSessionId === id);
  }
  plan() {
    const endedSessionIds: string[] = [];
    const open = [...this.#present.values()];
    let stored = this.#data.stored + open.length;
    for (const run of this.#data.open) {
      const current = this.#present.get(run.slotId);
      if (current?.agentSessionId === run.agentSessionId) {
        stored--;
        continue;
      }
      if (
        current ||
        this.#data.finished.includes(run.agentSessionId) ||
        (this.#data.boot && this.#boot && this.#data.boot !== this.#boot)
      )
        endedSessionIds.push(run.agentSessionId);
      else open.push(run);
    }
    if (open.length > HERDR_MAX_BATCH) throw new SessionError(occupied);
    if (stored > 65536) throw new SessionError(full);
    return { endedSessionIds, after: { open, stored, boot: this.#boot ?? this.#data.boot } };
  }
  stage(approval: Approval, body: string, after?: Update) {
    if (this.pending || Buffer.byteLength(body) > HERDR_MAX_BODY_BYTES)
      throw new SessionError(lost);
    this.#data.pending = { body, approvalId: approval.id, after };
    this.#save(approval);
  }
  reject(approval: Approval, endedSessionIds: string[] = []) {
    // The pending baseline can be the only record that a replacement ended a run.
    this.#data.finished = [...new Set([...this.#data.finished, ...endedSessionIds])];
    this.resolve(approval, false);
  }
  resolve(
    approval: Approval,
    accepted: HerdrSubmissionInput | false,
    minimum = 0,
    firstHeartbeat?: string,
  ) {
    const pending = this.pending;
    if (!pending) throw new SessionError(lost);
    if (accepted) {
      if (accepted.kind === "baseline") this.#sent.clear();
      if ("observations" in accepted)
        for (const { agentSessionId, status } of accepted.observations)
          this.#sent.set(agentSessionId, status);
      if (pending.after) {
        Object.assign(this.#data, pending.after);
        for (const run of this.#data.open)
          if (this.#provisional.get(run.slotId)?.agentSessionId === run.agentSessionId)
            this.#provisional.delete(run.slotId);
      }
      minimum = Date.parse(accepted.sentAt) + (accepted.kind === "heartbeat" ? 0 : 1);
    }
    this.#data.minimum = Math.max(this.minimum, minimum);
    clearPending(this.#data);
    if (firstHeartbeat) this.#data.pending = { body: firstHeartbeat, approvalId: approval.id };
    this.#save(approval);
  }
}
