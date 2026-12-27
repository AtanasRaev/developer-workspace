import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  HERDR_MAX_BATCH,
  HerdrSubmissionInput,
  HERDR_MAX_BODY_BYTES,
} from "@devws/contracts/herdr-values";
import type { AgentStatus, AgentType, Provider } from "./agent-observation.ts";
import { CliError } from "./error.ts";
import type { CoreKeys, CoreReading } from "./herdr-core-contract.ts";
import type { HerdrLocalState } from "./herdr-local-state.ts";

type Run = {
  slotId: string;
  agentSessionId: string;
  agentType: AgentType;
  proof: string | null;
  owner?: string;
  source?: string;
  since?: number;
};
type Update = { open: Run[]; stored: number; boot: string | null };
type Pending = { body: string; approvalId: string; after?: Update };
type Ledger = Update & {
  binding: string;
  key: string;
  provider: Provider;
  minimum: number;
  pending?: Pending;
  mode: "checking" | "durable" | "legacy" | "unapproved";
};
export class SessionError extends CliError {}
const lost =
  "The session key or session map is missing or damaged. Enroll a new device and use a new state directory.";
const full =
  "The device has 65,536 stored sessions. Continue with known open runs or enroll a new device.";
const occupied = "All 256 session slots are in use. Confirm exits or enroll a new device.";
const hex = /^[a-f0-9]{64}$/;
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
function read(state: HerdrLocalState) {
  try {
    const file = state.readSessions() as { data: Ledger; check: string } | undefined;
    if (file === undefined) {
      if (state.sessionPin() !== undefined) throw new SessionError(lost);
      return;
    }
    const { data, check } = file;
    if (!hex.test(data.key) || !Array.isArray(data.open) || check !== seal(data)) throw new Error();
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
export class Sessions {
  readonly #state: HerdrLocalState;
  readonly #data: Ledger;
  #check: string;
  readonly #boot: string | null;
  readonly #finished = new Set<string>();
  // Temporary evidence lives for one uninterrupted series of inventories.
  readonly #temporary = new Map<string, { client: string; type: AgentType; id: string }>();
  readonly #provisional = new Map<string, Run>();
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
    this.#restoreOwners(this.#data);
    if (this.pending?.after) this.#restoreOwners(this.pending.after);
  }
  static withoutApproval(state: HerdrLocalState, approval: Approval) {
    const data = read(state);
    if (!data || data.mode === "unapproved") return;
    data.mode = "unapproved";
    delete data.pending;
    state.writeSessions({ data, check: seal(data) }, approval);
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
    const previous = read(this.#state);
    if (!previous || seal(previous) !== this.#check) throw new SessionError(lost);
    const check = seal(this.#data);
    this.#state.writeSessions({ data: this.#data, check }, approval);
    this.#check = check;
  }
  mode(approval: Approval, mode: Ledger["mode"]) {
    this.#data.mode = mode;
    this.#save(approval);
  }
  #restoreOwners(update: Update) {
    if (this.#boot && this.#boot === update.boot)
      for (const run of update.open) {
        const owner = run.proof ?? run.owner;
        if (run.source && owner && run.since !== undefined)
          this.owners.set(run.source, { session: owner, time: run.since });
      }
  }
  uncertain({ session, client, slot }: CoreReading) {
    return (
      (!session && !client) ||
      (!this.#boot && !!this.#data.boot && this.#data.open.some((run) => run.slotId === slot))
    );
  }
  rememberReports(approval: Approval) {
    let changed = false;
    // A staged baseline can already be on the server. Update both possible
    // maps before retrying it. Only the local plan changes, never the body.
    for (const run of [...this.#data.open, ...(this.pending?.after?.open ?? [])]) {
      const owner = run.source && this.owners.get(run.source);
      if (owner && owner.session === (run.proof ?? run.owner) && owner.time !== run.since) {
        run.since = owner.time;
        changed = true;
      }
    }
    if (changed) this.#save(approval);
  }
  startInventory() {
    for (const slot of this.#temporary.keys())
      if (!this.#present.has(slot) && !this.#retry.has(slot)) this.forget(slot);
    this.#retry.clear();
    this.#present.clear();
  }
  retry(slot: string, hold = false) {
    this.#retry.add(slot);
    if (!hold) return;
    const run = this.#data.open.find((row) => row.slotId === slot);
    if (!run || this.#finished.has(run.agentSessionId)) return;
    const { slotId, agentSessionId, agentType } = run;
    const status = this.#sent.get(agentSessionId);
    if (!status) return;
    this.#present.set(slot, run);
    return { slotId, agentSessionId, agentType, status };
  }
  forget(slot: string) {
    this.#temporary.delete(slot);
  }
  continuedTemporary() {
    return this.#data.open.some(
      (run) =>
        this.#temporary.get(run.slotId)?.id === run.agentSessionId && this.#present.has(run.slotId),
    );
  }
  interrupt() {
    this.#temporary.clear();
    this.#sent.clear();
  }
  finish(slot: string) {
    this.#provisional.delete(slot);
    this.forget(slot);
    for (const run of [...this.#data.open, ...(this.pending?.after?.open ?? [])])
      if (run.slotId === slot) this.#finished.add(run.agentSessionId);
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
    since,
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
      !this.#finished.has(run.agentSessionId);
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
    const agentSessionId = same ? same.agentSessionId : continued ? temporary.id : randomUUID();
    if (proof) this.forget(slot);
    else this.#temporary.set(slot, { client: identity, type: agentType, id: agentSessionId });
    const run = {
      slotId: slot,
      agentSessionId,
      agentType,
      proof,
      ...(source ? { source, since: Date.parse(since), owner: proof ? undefined : client } : {}),
    };
    this.#present.set(slot, run);
    if (proof && !same) this.#provisional.set(slot, run);
    return { slotId: slot, agentSessionId };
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
        this.#finished.has(run.agentSessionId) ||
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
    // Keep an old status from moving to a different process after a crash.
    for (const run of this.#data.open) {
      const current = this.#present.get(run.slotId);
      if (current?.agentSessionId === run.agentSessionId) run.since = current.since;
    }
    this.#data.pending = { body, approvalId: approval.id, after };
    this.#save(approval);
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
        for (const id of this.#finished)
          if (!this.#data.open.some((r) => r.agentSessionId === id)) this.#finished.delete(id);
        // The live owner can already be newer than the accepted plan.
      }
      minimum = Date.parse(accepted.sentAt) + (accepted.kind === "heartbeat" ? 0 : 1);
    }
    this.#data.minimum = Math.max(this.minimum, minimum);
    if (firstHeartbeat) this.#data.pending = { body: firstHeartbeat, approvalId: approval.id };
    else delete this.#data.pending;
    this.#save(approval);
  }
}
