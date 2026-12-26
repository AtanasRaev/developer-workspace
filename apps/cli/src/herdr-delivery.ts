import { createHash, randomUUID } from "node:crypto";
import {
  HERDR_INTAKE_PATH,
  HERDR_MAX_BATCH,
  HERDR_MAX_BODY_BYTES,
  HerdrCredential,
  HerdrId,
  HerdrSubmissionInput,
} from "@devws/contracts/herdr-values";
import type { AgentObservation } from "./agent-observation.ts";
import { postAcknowledgment } from "./api.ts";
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
type Agent = Omit<AgentObservation, "order" | "observationId" | "observedAt">;

export function checkHerdrCredential(deviceId: string, credential: string) {
  if (
    !HerdrId.safeParse(deviceId).success ||
    !HerdrCredential.safeParse(credential).success ||
    credential.split(".")[1] !== deviceId
  ) {
    throw new Error("HERDR_INVALID_CREDENTIAL");
  }
}

export class HerdrDelivery {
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
    checkHerdrCredential(destination.deviceId, destination.credential);
    this.#url = new URL(HERDR_INTAKE_PATH, origin);
    this.#credential = destination.credential;
    this.#binding = createHash("sha256")
      .update(JSON.stringify([origin, destination.deviceId]))
      .digest("hex");
    this.#state = state;
    this.#clock = clock;
    this.#onBlocked = onBlocked;
  }

  begin(approval: Approval) {
    this.interrupt();
    return this.#state.bindDelivery(approval, this.#binding);
  }

  interrupt(gap = false) {
    this.#gap ||= gap || this.#stream !== undefined;
    this.#stream = undefined;
  }

  get minimumObservationTime() {
    // Advance ordered state even while wall time catches up with the baseline.
    return this.#stream ? Math.max(this.#stream.lastObservationAt + 1, this.#stream.lastSentAt) : 0;
  }

  get baselineRetryDelay() {
    if (this.#baselineRetryMinimum === undefined) return undefined;
    return Math.max(
      0,
      this.#baselineRetryMinimum - this.#clock.now() - baselineClockAllowanceMs,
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
      stream.heartbeatAt = now;
      return true;
    } catch (error) {
      // The server might have saved this heartbeat. Start a new stream at the next inventory.
      this.interrupt();
      if (error instanceof Error && error.message === "HERDR_LOCAL_STATE_UNAVAILABLE") throw error;
      return false;
    }
  }

  async deliver(
    approval: Approval,
    records: readonly HerdrRecord[],
    inventory: readonly Agent[],
    signal: AbortSignal,
    permitted: () => boolean,
  ) {
    const monotonic = this.#clock.monotonicNow();
    if (this.#blocked || monotonic < this.#retryAt || signal.aborted || !permitted()) return;
    const now = this.#clock.now();
    if (
      this.#baselineRetryMinimum !== undefined &&
      this.#baselineRetryMinimum > now + baselineClockAllowanceMs
    )
      return;
    this.#baselineRetryMinimum = undefined;

    if (records.some((record) => "kind" in record)) {
      this.interrupt();
      this.#gap = true;
    }
    if (this.#stream?.heartbeatAt !== undefined && monotonic - this.#stream.heartbeatAt >= 60_000) {
      this.interrupt();
    }

    try {
      if (!this.#stream) {
        const start = this.#state.nextDeliveryStart(this.#binding, now);
        if (start > now + baselineClockAllowanceMs) {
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
            observations: inventory.map((agent, index) => ({
              ...agent,
              order: index + 1,
              observationId: randomUUID(),
              observedAt: sentAt,
            })),
          },
          signal,
          permitted,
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
              observations: batch,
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
        this.#stream.heartbeatAt = heartbeatAt;
      }
    } catch (error) {
      this.interrupt();
      if (error instanceof Error && error.message === "HERDR_LOCAL_STATE_UNAVAILABLE") throw error;
      if (error instanceof Error && error.message === "HERDR_BASELINE_CONFLICT") return;
      if (!this.#blocked && !signal.aborted && permitted()) {
        this.#retryAt = this.#clock.monotonicNow() + 8_000;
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
    input: HerdrSubmissionInput,
    signal: AbortSignal,
    permitted: () => boolean,
    attempts = 3,
  ) {
    const body = JSON.stringify(HerdrSubmissionInput.parse(input));
    if (Buffer.byteLength(body) > HERDR_MAX_BODY_BYTES) throw new Error("HERDR_INTAKE_LIMIT");
    const sentAt = Date.parse(input.sentAt);
    const minimum = sentAt + (input.kind === "baseline" ? 1 : 0);
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (signal.aborted || !permitted()) break;
      // A request can reach the server without an acknowledgment.
      const restore =
        attempt === 0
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
        this.#state.confirmDelivery(approval, this.#binding, minimum);
        this.#baselineConflictBackoffMs = 0;
        this.#stream!.lastSentAt = sentAt;
        return;
      }
      if (status === 409) {
        if (
          input.kind === "baseline" &&
          minimumBaselineAt !== undefined &&
          minimumBaselineAt > sentAt
        ) {
          // Intake checked the actual bound under the device lock.
          this.#state.confirmDelivery(approval, this.#binding, minimumBaselineAt);
          this.#baselineRetryMinimum = minimumBaselineAt;
          // Permit the first prompt retry. Repeated conflicts require a monotonic wait.
          this.#retryAt = this.#clock.monotonicNow() + this.#baselineConflictBackoffMs;
          this.#baselineConflictBackoffMs = Math.min(
            30_000,
            Math.max(2_000, this.#baselineConflictBackoffMs * 2),
          );
          throw new Error("HERDR_BASELINE_CONFLICT");
        } else {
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
