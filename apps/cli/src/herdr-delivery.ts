import { randomUUID } from "node:crypto";
import {
  HERDR_INTAKE_PATH,
  HERDR_MAX_BATCH,
  HERDR_MAX_BODY_BYTES,
  HerdrCredential,
  HerdrId,
  HerdrSubmissionInput,
} from "@devws/contracts/herdr-values";
import type { AgentObservation } from "./agent-observation.ts";
import { bindingFor, SessionError, Sessions } from "./herdr-sessions.ts";
import { postAcknowledgment, supportsSessions } from "./api.ts";
import type { Clock } from "./herdr-connector.ts";
import {
  baselineClockAllowanceMs,
  type HerdrLocalState,
  type HerdrRecord,
} from "./herdr-local-state.ts";
import { requirePrivateDiagnostics } from "./private-diagnostics.ts";
import { parseOrigin } from "./state.ts";

export type HerdrDestination = { server: string; deviceId: string; credential: string };
type Approval = NonNullable<ReturnType<HerdrLocalState["approval"]>>;
type Agent = Omit<AgentObservation, "order" | "observationId" | "observedAt"> & { slotId?: string };

export function checkHerdrCredential(deviceId: string, saved: string) {
  // Secret Service keys already include the device ID. Keep the saved
  // credential and key fingerprint within the original 100-byte limit.
  const match = /^b2\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{43})$/.exec(saved);
  const credential = match ? "herdr1." + deviceId + "." + match[2] : saved;
  if (
    !HerdrId.safeParse(deviceId).success ||
    !HerdrCredential.safeParse(credential).success ||
    credential.split(".")[1] !== deviceId
  ) {
    throw new Error("HERDR_INVALID_CREDENTIAL");
  }
  return { credential, expected: match?.[1] };
}

export class HerdrDelivery {
  readonly #expected?: string;
  #sessions?: Sessions;
  #supported = false;
  #projects = false;
  #refresh = false;
  #lastBeat?: number;
  #conflicts = 0;
  readonly #url: URL;
  readonly #credential: string;
  readonly #binding: string;
  #state: HerdrLocalState;
  #clock: Clock;
  #stream?: {
    id: string;
    sequence: number;
    startedAt: number;
    lastObservationAt: number;
    lastSentAt: number;
    heartbeatAt?: number;
  };
  #retryAt = 0;
  #baselineRetryMinimum?: number;
  #baselineConflictBackoffMs = 0;
  #nextHintAt = 0;
  #gap = false;
  #blocked = false;
  readonly #onBlocked?: (status: 401 | 403) => void;

  constructor(
    destination: HerdrDestination,
    state: HerdrLocalState,
    clock: Clock,
    onBlocked?: (status: 401 | 403) => void,
  ) {
    requirePrivateDiagnostics();
    const origin = parseOrigin(destination.server, false);
    const login = checkHerdrCredential(destination.deviceId, destination.credential);
    this.#url = new URL(HERDR_INTAKE_PATH, origin);
    this.#credential = login.credential;
    this.#expected = login.expected;
    this.#binding = bindingFor(origin, destination.deviceId);
    this.#state = state;
    this.#clock = clock;
    this.#onBlocked = onBlocked;
  }

  begin(approval: Approval) {
    this.interrupt();
    return this.#state.bindDelivery(approval, this.#binding);
  }

  async prepare(approval: Approval, provider: AgentObservation["provider"], signal: AbortSignal) {
    if (!this.#expected) {
      Sessions.withoutApproval(this.#state, approval);
      return;
    }
    const book = new Sessions(this.#state, this.#binding, provider, this.#expected);
    const support = await supportsSessions(this.#url, signal);
    this.#supported = !!support;
    this.#projects = provider === "herdr-core" && support === "projects";
    if (signal.aborted) return;
    // Never replay an upload after withdrawal or a change of scope.
    if (book.pending && book.pending.approvalId !== approval.id) book.resolve(approval, false);
    this.#sessions = this.#supported || book.pending ? book : undefined;
    book.mode(approval, this.#supported ? "durable" : "legacy");
    if (book.minimum) this.#gap = true;
  }
  get supportsProjects() {
    return this.#projects;
  }
  get sessions() {
    return this.#sessions;
  }
  beforeInventory() {
    // Reserve both three-attempt exchanges before using any continuity evidence.
    if (
      this.#sessions &&
      this.#lastBeat !== undefined &&
      this.#clock.monotonicNow() - this.#lastBeat + 32000 >= 90000
    )
      this.interrupt(true);
  }
  reconciled(unchanged: boolean) {
    if (!this.#refresh || !this.#stream || !unchanged) return false;
    this.#refresh = false;
    return true;
  }
  inventoryChanged() {
    if (!this.#sessions) this.interrupt();
    else this.#stream = undefined;
  }
  interrupt(gap = false) {
    this.#gap ||= gap || this.#stream !== undefined;
    this.#stream = undefined;
    this.#lastBeat = undefined;
    this.#sessions?.interrupt();
  }

  get minimumObservationTime() {
    // Advance ordered state even while wall time catches up with the baseline.
    return Math.max(
      this.#sessions?.minimum ?? 0,
      this.#stream ? Math.max(this.#stream.lastObservationAt + 1, this.#stream.lastSentAt) : 0,
    );
  }

  get baselineRetryDelay() {
    if (this.#blocked) return;
    if (this.#refresh) return 0;
    if (this.#baselineRetryMinimum === undefined) return undefined;
    return Math.max(
      0,
      this.#baselineRetryMinimum -
        this.#clock.now() -
        (this.#sessions ? 0 : baselineClockAllowanceMs),
      this.#retryAt - this.#clock.monotonicNow(),
    );
  }

  get canAuthorizeHint() {
    return !this.#blocked && this.#stream?.heartbeatAt !== undefined;
  }

  async authorizeHint(approval: Approval, signal: AbortSignal, permitted: () => boolean) {
    const now = this.#clock.monotonicNow();
    const stream = this.#stream;
    if (
      this.#blocked ||
      stream?.heartbeatAt === undefined ||
      now < this.#nextHintAt ||
      now < this.#retryAt ||
      signal.aborted ||
      !permitted()
    )
      return false;

    this.#nextHintAt = now + 5_000;
    try {
      stream.sequence++;
      await this.#submit(
        approval,
        { ...this.#envelope(this.#clock.now()), kind: "heartbeat" },
        signal,
        permitted,
        1,
      );
      this.#lastBeat = stream.heartbeatAt = now;
      return true;
    } catch (error) {
      // The server might have saved this heartbeat. Start a new stream at the next inventory.
      this.interrupt();
      if (
        error instanceof SessionError ||
        (error instanceof Error && error.message === "HERDR_LOCAL_STATE_UNAVAILABLE")
      )
        throw error;
      return false;
    }
  }

  async deliver(
    approval: Approval,
    records: readonly HerdrRecord[],
    inventory: readonly Agent[],
    signal: AbortSignal,
    permitted: () => boolean,
    proposals?: ReadonlyMap<string, string>,
  ) {
    this.#refresh = false;
    const book = this.#sessions;
    const monotonic = this.#clock.monotonicNow();
    if (this.#blocked || monotonic < this.#retryAt || signal.aborted || !permitted()) return;
    const now = this.#clock.now();
    if (
      this.#baselineRetryMinimum !== undefined &&
      this.#baselineRetryMinimum > now + (book ? 0 : baselineClockAllowanceMs)
    )
      return;
    this.#baselineRetryMinimum = undefined;

    const lost = records.some((record) => "kind" in record);
    const stale =
      this.#stream?.heartbeatAt !== undefined && monotonic - this.#stream.heartbeatAt >= 60_000;
    if (lost || stale) {
      this.#stream = undefined;
      this.#gap = true;
    }

    try {
      if (book?.pending) {
        // A saved baseline and its first beat form a barrier. A restart can
        // find either half here, even if the server saved it before the crash.
        while (book.pending) await this.#submit(approval, undefined, signal, permitted);
        this.interrupt(true);
        this.#refresh = true;
        return;
      }
      const plan = book?.plan();
      if (plan?.endedSessionIds.length) this.inventoryChanged();
      if (!this.#stream) {
        // Appending changes can itself overflow the queue. Never publish a
        // held status or a continued temporary ID from before that loss.
        if (this.#gap && book?.usesContinuity) {
          this.interrupt(true);
          this.#refresh = true;
          return;
        }
        const start = Math.max(
          book?.minimum ?? 0,
          this.#state.nextDeliveryStart(this.#binding, now),
        );
        if (start > now + (book ? 0 : baselineClockAllowanceMs)) {
          this.#baselineRetryMinimum = start;
          return;
        }
        const sentAt = new Date(start).toISOString();
        this.#stream = {
          id: randomUUID(),
          sequence: 0,
          startedAt: start,
          lastObservationAt: start,
          lastSentAt: start,
        };
        await this.#submit(
          approval,
          {
            ...this.#envelope(start),
            sequence: 0,
            kind: "baseline",
            gapBeforeBaseline: this.#gap,
            ...(plan ? { durableSessions: true, endedSessionIds: plan.endedSessionIds } : {}),
            observations: inventory.map((agent, index) => ({
              ...agent,
              ...(this.#projects &&
              book &&
              agent.slotId &&
              proposals?.has(agent.slotId) &&
              !book.accepted(agent.agentSessionId)
                ? { projectId: proposals.get(agent.slotId) }
                : {}),
              order: index + 1,
              observationId: randomUUID(),
              observedAt: sentAt,
            })),
          },
          signal,
          permitted,
          3,
          plan?.after,
        );
      } else {
        const observations = records.filter(
          (record): record is AgentObservation => !("kind" in record),
        );
        for (let start = 0; start < observations.length; start += HERDR_MAX_BATCH) {
          const batch = observations.slice(start, start + HERDR_MAX_BATCH);
          const lastObservationAt = Math.max(
            ...batch.map(({ observedAt }) => Date.parse(observedAt)),
          );
          this.#stream.sequence++;
          await this.#submit(
            approval,
            {
              ...this.#envelope(Math.max(now, lastObservationAt)),
              kind: "observations",
              observations: book
                ? batch.map((r) => ({
                    ...r,
                    slotId: inventory.find((a) => a.agentSessionId === r.agentSessionId)?.slotId,
                  }))
                : batch,
            },
            signal,
            permitted,
          );
          this.#stream.lastObservationAt = Math.max(
            this.#stream.lastObservationAt,
            lastObservationAt,
          );
          this.#state.acknowledge(approval, batch.at(-1)!.order);
        }
      }
      const last = records.at(-1);
      if (last) this.#state.acknowledge(approval, last.order);
      this.#gap = false;

      const heartbeatAt = this.#clock.monotonicNow();
      if (
        this.#stream.heartbeatAt === undefined ||
        heartbeatAt - this.#stream.heartbeatAt >= 25_000
      ) {
        this.#stream.sequence++;
        await this.#submit(
          approval,
          {
            ...this.#envelope(this.#clock.now()),
            kind: "heartbeat",
          },
          signal,
          permitted,
        );
        if (book && this.#stream.heartbeatAt === undefined) this.#refresh = true;
        const late =
          book &&
          this.#lastBeat !== undefined &&
          this.#clock.monotonicNow() - this.#lastBeat >= 90000;
        this.#lastBeat = this.#stream.heartbeatAt = heartbeatAt;
        if (late) {
          this.interrupt(true);
          this.#refresh = true;
        }
      }
    } catch (error) {
      if (
        error instanceof SessionError ||
        (error instanceof Error && error.message === "HERDR_LOCAL_STATE_UNAVAILABLE")
      )
        throw error;
      if (error instanceof Error && error.message === "HERDR_BASELINE_CONFLICT") {
        this.inventoryChanged();
        return;
      }
      this.interrupt(true);
      if (!this.#blocked && !signal.aborted && permitted()) {
        this.#retryAt = this.#clock.monotonicNow() + 8_000;
      }
    } finally {
      if (!this.#supported && book && !book.pending) {
        this.#sessions = undefined;
        this.#refresh = true;
      }
    }
  }

  #envelope(now: number) {
    const stream = this.#stream!;
    return {
      version: 1 as const,
      submissionId: randomUUID(),
      streamId: stream.id,
      sequence: stream.sequence,
      sentAt: new Date(Math.max(now, stream.startedAt, stream.lastSentAt)).toISOString(),
    };
  }

  async #submit(
    approval: Approval,
    next: HerdrSubmissionInput | undefined,
    signal: AbortSignal,
    permitted: () => boolean,
    attempts = 3,
    after?: ReturnType<Sessions["plan"]>["after"],
  ) {
    const book = this.#sessions;
    const saved = book?.pending?.body;
    const input = HerdrSubmissionInput.parse(saved ? JSON.parse(saved) : next);
    let body = saved ?? JSON.stringify(input);
    if (!saved && input.kind === "baseline" && Buffer.byteLength(body) > HERDR_MAX_BODY_BYTES) {
      for (const observation of input.observations) delete observation.projectId;
      body = JSON.stringify(input);
    }
    if (Buffer.byteLength(body) > HERDR_MAX_BODY_BYTES) throw new Error("HERDR_INTAKE_LIMIT");
    if (book && !saved) book.stage(approval, body, after);
    const sentAt = Date.parse(input.sentAt);
    const minimum = sentAt + (input.kind === "baseline" ? 1 : 0);
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (signal.aborted || !permitted()) break;
      // A request can reach the server without an acknowledgment.
      const restore =
        !book && attempt === 0
          ? this.#state.recordDeliveryAttempt(approval, this.#binding, minimum)
          : undefined;
      if (signal.aborted || !permitted()) {
        restore?.();
        break;
      }
      const { status, minimumBaselineAt } = await postAcknowledgment(
        this.#url,
        this.#credential,
        body,
        signal,
      ).catch((): { status: number; minimumBaselineAt?: number } => ({ status: 0 }));
      if (status === 401 || status === 403) {
        this.#blocked = true;
        this.#onBlocked?.(status);
        break;
      }
      if (signal.aborted || !permitted()) break;
      if (status === 204) {
        if (book) {
          const beat =
            input.kind === "baseline"
              ? JSON.stringify({
                  version: 1,
                  submissionId: randomUUID(),
                  streamId: input.streamId,
                  sequence: 1,
                  sentAt: new Date(Math.max(sentAt, this.#clock.now())).toISOString(),
                  kind: "heartbeat",
                })
              : undefined;
          book.resolve(approval, input, 0, beat);
          this.#conflicts = 0;
        } else this.#state.confirmDelivery(approval, this.#binding, minimum);
        this.#baselineConflictBackoffMs = 0;
        if (this.#stream) this.#stream.lastSentAt = sentAt;
        return;
      }
      if (status === 400 && book) {
        book.reject(approval, input.kind === "baseline" ? input.endedSessionIds : undefined);
        // After a rollback, retry once with a fresh inventory. It cannot contain proposals.
        const rejectedProposal =
          saved &&
          this.#supported &&
          !this.#projects &&
          input.kind === "baseline" &&
          input.observations.some((row) => row.projectId);
        if (!rejectedProposal) {
          book.mode(approval, "legacy");
          this.#sessions = undefined;
          this.#projects = false;
        }
        this.#refresh = true;
        throw new Error("HERDR_BASELINE_CONFLICT");
      }
      if (status === 409) {
        if (
          input.kind === "baseline" &&
          minimumBaselineAt !== undefined &&
          minimumBaselineAt > sentAt
        ) {
          // Intake checked the actual bound under the device lock.
          if (book) book.resolve(approval, false, minimumBaselineAt);
          else this.#state.confirmDelivery(approval, this.#binding, minimumBaselineAt);
          this.#baselineRetryMinimum = minimumBaselineAt;
          // Permit the first prompt retry. Repeated conflicts require a monotonic wait.
          this.#retryAt = this.#clock.monotonicNow() + this.#baselineConflictBackoffMs;
          this.#baselineConflictBackoffMs = Math.min(
            30_000,
            Math.max(2_000, this.#baselineConflictBackoffMs * 2),
          );
          throw new Error("HERDR_BASELINE_CONFLICT");
        } else {
          if (book) {
            book.resolve(approval, false);
            if (
              input.kind === "baseline" &&
              this.#clock.now() - sentAt <= 60000 &&
              ++this.#conflicts > 1
            )
              throw new SessionError(
                "The server refused the session map. Check the clock and the session limits. Enroll a new device if necessary.",
              );
          }
          // A conflict on the first attempt means this submission did not commit.
          restore?.();
        }
      }
      if (status >= 400 && status < 500 && status !== 429) break;
      if (attempt + 1 < attempts) await this.#clock.wait(250 * 2 ** attempt, signal);
    }
    throw new Error("HERDR_INTAKE_UNAVAILABLE");
  }
}
