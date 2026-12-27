import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  agentStatuses,
  agentTypes,
  type AgentObservation,
  type Provider,
} from "./agent-observation.ts";
import { CliError } from "./error.ts";
import { isObject } from "./herdr-discovery-contract.ts";
import { lockHerdrFile, lockHerdrHandle } from "./herdr-endpoint-lock.ts";
import { checkPrivateDirectory, isHerdrEndpoint } from "./herdr-ipc.ts";

export type HerdrSelection = Readonly<{
  endpoint: string;
  scope: "session" | readonly string[];
}>;
type Approval = HerdrSelection & { id: string; interrupted?: true };
export type Gap = Pick<AgentObservation, "order" | "observedAt" | "observationId"> & {
  kind: "gap";
};
export type HerdrRecord = AgentObservation | Gap;
type Queue = { approvalId: string; nextOrder: number; records: HerdrRecord[] };
type Delivery = { binding: string; confirmedMinimum: number; pendingMinimum: number };
type NewRecord = Omit<AgentObservation, "observationId" | "order" | "observedAt"> | { kind: "gap" };

const defaultLimits = { count: 1024, bytes: 256 * 1024, ageMs: 24 * 60 * 60 * 1000 };
// A stream's ordering floor can be slightly ahead of wall time during catch-up.
const futureToleranceMs = 5_000;
export const baselineClockAllowanceMs = 1_000;
type Limits = typeof defaultLimits;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const decoder = new TextDecoder("utf-8", { fatal: true });

function missing(error: unknown) {
  return isObject(error) && error.code === "ENOENT";
}

function isId(value: unknown): value is string {
  return typeof value === "string" && uuid.test(value);
}

function isOrder(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

function isSelection(value: unknown): value is HerdrSelection {
  if (!isObject(value) || !isHerdrEndpoint(value.endpoint)) return false;
  const { scope } = value;
  return (
    scope === "session" ||
    (Array.isArray(scope) &&
      scope.length > 0 &&
      scope.length <= 256 &&
      new Set(scope).size === scope.length &&
      scope.every((id: unknown) => typeof id === "string" && id.length > 0 && id.length <= 256))
  );
}

function isApproval(value: unknown): value is Approval {
  return (
    isObject(value) &&
    Object.keys(value).length === (value.interrupted === true ? 4 : 3) &&
    isId(value.id) &&
    isSelection(value)
  );
}

function sameApproval(current: Approval, approval: Approval) {
  return (
    current.id === approval.id &&
    current.endpoint === approval.endpoint &&
    JSON.stringify(current.scope) === JSON.stringify(approval.scope)
  );
}

function isRecord(value: unknown, provider: Provider): value is HerdrRecord {
  if (!isObject(value)) return false;
  const { observationId, observedAt, order } = value;
  if (!isId(observationId) || !isOrder(order) || typeof observedAt !== "string") return false;
  const time = Date.parse(observedAt);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== observedAt) return false;
  if (value.kind === "gap") return Object.keys(value).length === 4;
  return (
    Object.keys(value).length === 7 &&
    value.provider === provider &&
    isId(value.agentSessionId) &&
    agentTypes.some((type) => type === value.agentType) &&
    agentStatuses.some((status) => status === value.status)
  );
}

function isQueue(value: unknown, provider: Provider): value is Queue {
  if (
    !isObject(value) ||
    Object.keys(value).length !== 3 ||
    !isId(value.approvalId) ||
    !isOrder(value.nextOrder) ||
    !Array.isArray(value.records) ||
    value.records.length > defaultLimits.count ||
    !value.records.every((record: unknown) => isRecord(record, provider))
  )
    return false;
  let previous = 0;
  for (const record of value.records) {
    if (record.order <= previous || record.order >= value.nextOrder) return false;
    previous = record.order;
  }
  return true;
}

export class HerdrLocalState {
  readonly #provider: Provider;
  #directory: string;
  #limits: Limits;
  #now: () => number;

  constructor(
    directory: string,
    now: () => number,
    limits: Partial<Limits> = {},
    provider: Provider = "herdr",
    create = true,
  ) {
    this.#provider = provider;
    this.#directory = directory;
    this.#now = now;
    this.#limits = { ...defaultLimits, ...limits };
    const { count, bytes, ageMs } = this.#limits;
    if (
      ![count, bytes, ageMs].every(Number.isSafeInteger) ||
      count < 1 ||
      count > defaultLimits.count ||
      bytes < 256 ||
      bytes > defaultLimits.bytes ||
      ageMs < 1 ||
      ageMs > defaultLimits.ageMs
    )
      throw new Error("HERDR_INVALID_LIMIT");
    try {
      try {
        if (create) mkdirSync(directory, { mode: 0o700 });
      } catch (error) {
        if (!isObject(error) || error.code !== "EEXIST") throw error;
      }
      checkPrivateDirectory(directory);
    } catch {
      throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
    }
  }

  #read(name: string, maxBytes: number, retryUnlinked = false): unknown {
    const path = join(this.#directory, name);
    try {
      checkPrivateDirectory(this.#directory);
      if (!lstatSync(path).isFile()) throw new Error();
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = fstatSync(fd);
        // An atomic replacement can unlink the previous file after open.
        if (retryUnlinked && stat.nlink === 0) return this.#read(name, maxBytes);
        if (
          !stat.isFile() ||
          stat.nlink !== 1 ||
          stat.uid !== process.geteuid?.() ||
          (stat.mode & 0o077) !== 0 ||
          stat.size > maxBytes
        )
          throw new Error();
        const buffer = Buffer.alloc(stat.size + 1);
        let offset = 0;
        while (offset < buffer.length) {
          const count = readSync(fd, buffer, offset, buffer.length - offset, null);
          if (!count) break;
          offset += count;
        }
        if (offset !== stat.size) throw new Error();
        return JSON.parse(decoder.decode(buffer.subarray(0, offset))) as unknown;
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      if (missing(error)) {
        // A missing file is valid only inside a verified state directory.
        try {
          checkPrivateDirectory(this.#directory);
          return undefined;
        } catch {
          throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
        }
      }
      throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
    }
  }

  #write(name: string, serialized: string, permitted: () => boolean = () => true, create = false) {
    const temporary = join(this.#directory, `temp-${crypto.randomUUID()}`);
    try {
      checkPrivateDirectory(this.#directory);
      const fd = openSync(temporary, "wx", 0o600);
      try {
        writeFileSync(fd, serialized);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      if (!permitted()) throw new Error();
      const path = join(this.#directory, name);
      this.#syncDirectory((directory) => {
        if (create) {
          // Serialize the first rename. A crash releases the lock and leaves at most a temp file.
          lockHerdrHandle(directory);
          if (existsSync(path)) throw new Error();
        }
        renameSync(temporary, path);
      });
    } catch {
      try {
        unlinkSync(temporary);
      } catch {
        /* The rename may have completed. */
      }
      throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
    }
  }

  #syncDirectory(publish?: (directory: number) => void) {
    const fd = openSync(
      this.#directory,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      publish?.(fd);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  #consent() {
    const value = this.#read("consent.json", 512 * 1024);
    if (!isObject(value)) return value;
    // The original Herdr format has no provider, including after a local stop.
    const { provider = "herdr", ...consent } = value;
    if (provider !== this.#provider) {
      throw new CliError(
        "This state directory belongs to another provider. Specify a separate --state directory.",
      );
    }
    return consent;
  }

  #serializeConsent(value: object) {
    return JSON.stringify(
      this.#provider === "herdr" ? value : { provider: this.#provider, ...value },
    );
  }

  approval(): Approval | undefined {
    const value = this.#consent();
    if (value === undefined) return undefined;
    if (
      isObject(value) &&
      value.stopped === true &&
      Object.keys(value).length === (value.interrupted === true ? 2 : 1)
    )
      return undefined;
    if (isApproval(value)) return value;
    throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
  }

  permits(approval: Approval): boolean {
    const current = this.approval();
    return current !== undefined && sameApproval(current, approval);
  }

  approve(selection: HerdrSelection) {
    if (!isSelection(selection)) throw new Error("HERDR_INVALID_SELECTION");
    const previous = this.#consent();
    // An empty queue also marks a previous observation period.
    const interrupted =
      isObject(previous) &&
      (previous.interrupted === true ||
        (isId(previous.id) && existsSync(join(this.#directory, "queue.json"))));
    const approval: Approval = {
      id: crypto.randomUUID(),
      endpoint: selection.endpoint,
      scope: selection.scope === "session" ? "session" : [...selection.scope].sort(),
      ...(interrupted ? { interrupted: true } : {}),
    };
    this.#clearConsent(interrupted, previous === undefined);
    this.#write("consent.json", this.#serializeConsent(approval));
    return approval;
  }

  stop(running?: Approval) {
    let interrupted = existsSync(join(this.#directory, "queue.json"));
    try {
      const previous = this.#consent();
      if (running && isApproval(previous) && !sameApproval(previous, running)) return false;
      interrupted ||= isObject(previous) && previous.interrupted === true;
    } catch (error) {
      if (error instanceof CliError) throw error;
      // Stop also clears unreadable consent.
    }
    this.#clearConsent(interrupted);
    return true;
  }

  #clearConsent(interrupted: boolean, create = false) {
    // Invalidate consent first. A crash between these two operations keeps collection off.
    this.#write(
      "consent.json",
      this.#serializeConsent(interrupted ? { stopped: true, interrupted } : { stopped: true }),
      undefined,
      create,
    );
    try {
      unlinkSync(join(this.#directory, "queue.json"));
      this.#syncDirectory();
    } catch (error) {
      if (!missing(error)) throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
    }
  }

  queue(approval: Approval, additions: readonly NewRecord[] = []): HerdrRecord[] {
    return this.#queue(approval, additions);
  }

  begin(approval: Approval, starting: boolean): void {
    this.#queue(approval, [], starting ? "starting" : "paused");
  }

  discardUnacknowledged(approval: Approval): void {
    this.#queue(approval, [{ kind: "gap" }], "discontinuity");
  }

  acknowledge(approval: Approval, through: number): void {
    this.#queue(approval, [], undefined, through);
  }

  bindDelivery(approval: Approval, binding: string): Approval {
    const previous = this.#delivery();
    if (previous?.binding === binding) return approval;
    if (!this.permits(approval)) throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
    // Discard the queue before changing its destination, including on first enrollment.
    try {
      unlinkSync(join(this.#directory, "queue.json"));
      this.#syncDirectory();
    } catch (error) {
      if (!missing(error)) throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
    }
    const { id, endpoint, scope } = approval;
    const boundApproval = { id, endpoint, scope };
    if (approval.interrupted) {
      this.#write("consent.json", this.#serializeConsent(boundApproval), () =>
        this.permits(approval),
      );
    }
    this.#writeDelivery(boundApproval, { binding, confirmedMinimum: 0, pendingMinimum: 0 });
    return boundApproval;
  }

  nextDeliveryStart(binding: string, now: number): number {
    const previous = this.#boundDelivery(binding);
    // An ambiguous request can have committed. Prefer its bound if wall time is close.
    // Otherwise let intake reject a candidate below its confirmed minimum.
    const pending =
      previous.pendingMinimum <= now + baselineClockAllowanceMs ? previous.pendingMinimum : 0;
    return Math.max(now, previous.confirmedMinimum, pending);
  }

  recordDeliveryAttempt(approval: Approval, binding: string, minimum: number) {
    const previous = this.#boundDelivery(binding);
    const pendingMinimum = Math.max(previous.pendingMinimum, minimum);
    if (pendingMinimum === previous.pendingMinimum) return;
    this.#writeDelivery(approval, { ...previous, pendingMinimum });
    // Restore only if this attempt could not have committed.
    return () => {
      if (this.permits(approval)) this.#writeDelivery(approval, previous);
    };
  }

  confirmDelivery(approval: Approval, binding: string, minimum: number) {
    const previous = this.#boundDelivery(binding);
    this.#writeDelivery(approval, {
      binding,
      confirmedMinimum: Math.max(previous.confirmedMinimum, minimum),
      pendingMinimum: 0,
    });
  }

  sessionPin() {
    return this.#read("sessions.pin", 128);
  }
  pinSessions(pin: string) {
    // Publish the journal first. A crash before this marker is safe to resume at login.
    if (this.sessionPin() === undefined)
      this.#write("sessions.pin", JSON.stringify(pin), undefined, true);
    return pin;
  }
  readProjectRules() {
    return this.#read("project-map.json", 1024 * 1024, true);
  }
  updateProjectRules(update: () => readonly object[]) {
    // Writers serialize the read and rename. Readers never wait for the lock.
    checkPrivateDirectory(this.#directory);
    const release = lockHerdrFile(join(this.#directory, "project-map.lock"), true);
    try {
      this.#write("project-map.json", JSON.stringify(update()));
    } finally {
      release();
    }
  }
  readSessions() {
    return this.#read("sessions.json", 512 * 1024);
  }
  writeSessions(value: object, approval?: Approval) {
    this.#write(
      "sessions.json",
      JSON.stringify(value),
      () => !approval || this.permits(approval),
      !approval,
    );
  }

  #writeDelivery(approval: Approval, value: Delivery) {
    this.#write("delivery.json", JSON.stringify(value), () => this.permits(approval));
  }

  #boundDelivery(binding: string): Delivery {
    const previous = this.#delivery();
    if (previous?.binding !== binding) throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
    return previous;
  }

  #delivery(): Delivery | undefined {
    const value = this.#read("delivery.json", 256);
    if (value === undefined) return undefined;
    if (
      isObject(value) &&
      typeof value.binding === "string" &&
      /^[a-f0-9]{64}$/.test(value.binding)
    ) {
      const valid = (bound: unknown): bound is number => bound === 0 || isOrder(bound);
      if (
        Object.keys(value).length === 3 &&
        valid(value.confirmedMinimum) &&
        valid(value.pendingMinimum)
      ) {
        return {
          binding: value.binding,
          confirmedMinimum: value.confirmedMinimum,
          pendingMinimum: value.pendingMinimum,
        };
      }
      if (
        Object.keys(value).length === (value.lastSentAt === undefined ? 2 : 3) &&
        valid(value.lastStart) &&
        (value.lastSentAt === undefined || valid(value.lastSentAt))
      ) {
        // Both legacy formats can include an unacknowledged or incomplete bound.
        return {
          binding: value.binding,
          confirmedMinimum: 0,
          pendingMinimum: Math.max(
            value.lastStart ? value.lastStart + 1 : 0,
            value.lastSentAt ?? 0,
          ),
        };
      }
    }
    throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
  }

  #queue(
    approval: Approval,
    additions: readonly NewRecord[],
    period?: "starting" | "paused" | "discontinuity",
    acknowledgedThrough?: number,
  ): HerdrRecord[] {
    if (!this.permits(approval)) return [];
    const stored = this.#read("queue.json", defaultLimits.bytes);
    if (stored !== undefined && !isQueue(stored, this.#provider))
      throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
    const queue: Queue =
      stored?.approvalId === approval.id
        ? stored
        : { approvalId: approval.id, nextOrder: 1, records: [] };
    const before = JSON.stringify(queue);
    if (period === "discontinuity") queue.records = [];
    if (acknowledgedThrough !== undefined) {
      queue.records = queue.records.filter(({ order }) => order > acknowledgedThrough);
    }
    const previousPeriod = stored?.approvalId === approval.id || approval.interrupted;
    if (period && previousPeriod) additions = [{ kind: "gap" }];
    const now = this.#now();
    const observedAt = new Date(now).toISOString();
    for (const record of additions) {
      if (!Number.isSafeInteger(queue.nextOrder + 1))
        throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
      const tail = queue.records.at(-1);
      if (
        "kind" in record &&
        tail &&
        "kind" in tail &&
        now - Date.parse(tail.observedAt) < this.#limits.ageMs &&
        now >= Date.parse(tail.observedAt)
      )
        continue;
      const fields = { observationId: crypto.randomUUID(), observedAt, order: queue.nextOrder++ };
      const entry =
        "kind" in record
          ? { ...fields, kind: "gap" as const }
          : {
              ...fields,
              provider: record.provider,
              agentSessionId: record.agentSessionId,
              agentType: record.agentType,
              status: record.status,
            };
      if (!isRecord(entry, this.#provider)) throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
      queue.records.push(entry);
    }

    // Treat any expired prefix as lost. Include an expired gap only if observations expired.
    let lastExpired = -1;
    for (const [index, record] of queue.records.entries()) {
      const age = now - Date.parse(record.observedAt);
      if (age >= this.#limits.ageMs || age < -futureToleranceMs) lastExpired = index;
    }
    let lostOrder = 0;
    const drop = (record: HerdrRecord) => {
      if (!("kind" in record)) lostOrder = record.order;
    };
    queue.records.splice(0, lastExpired + 1).forEach(drop);
    let lossId: string | undefined;
    let retainedGap: Gap | undefined;
    let serialized: string;
    for (;;) {
      const first = queue.records[0];
      let gap: Gap | undefined;
      if (!first || !("kind" in first)) {
        gap = lostOrder
          ? {
              kind: "gap",
              order: lostOrder,
              observedAt,
              observationId: (lossId ??= crypto.randomUUID()),
            }
          : retainedGap;
      }
      const records = gap ? [gap, ...queue.records] : queue.records;
      serialized = JSON.stringify({ ...queue, records });
      if (
        records.length <= this.#limits.count &&
        Buffer.byteLength(serialized) <= this.#limits.bytes
      ) {
        queue.records = records;
        break;
      }
      const oldest = queue.records.shift()!;
      if ("kind" in oldest) retainedGap = oldest;
      else drop(oldest);
    }
    if (serialized !== before || (period === "starting" && !previousPeriod)) {
      this.#write("queue.json", serialized, () => this.permits(approval));
    }
    return this.permits(approval) ? queue.records : [];
  }
}
