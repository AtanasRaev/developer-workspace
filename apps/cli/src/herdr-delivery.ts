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
import type { HerdrLocalState, HerdrRecord } from "./herdr-local-state.ts";
import { requirePrivateDiagnostics } from "./private-diagnostics.ts";
import { parseOrigin } from "./state.ts";

export type HerdrDestination = { server: string; deviceId: string; credential: string };
type Approval = NonNullable<ReturnType<HerdrLocalState["approval"]>>;
type Agent = Omit<AgentObservation, "order" | "observationId" | "observedAt">;
type Clock = { now: () => number; wait: (ms: number, signal: AbortSignal) => Promise<void> };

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
  #stream?: { id: string; sequence: number; startedAt: number; heartbeatAt?: number };
  #retryAt = 0;
  #nextHintAt = 0;
  #gap = false;
  #blocked = false;
  readonly #onBlocked?: () => void;

  constructor(
    destination: HerdrDestination,
    state: HerdrLocalState,
    clock: Clock,
    onBlocked?: () => void,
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

  interrupt() {
    this.#gap ||= this.#stream !== undefined;
    this.#stream = undefined;
  }

  get canAuthorizeHint() {
    return !this.#blocked && this.#stream?.heartbeatAt !== undefined;
  }

  async authorizeHint(signal: AbortSignal, permitted: () => boolean) {
    const now = this.#clock.now();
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
      await this.#submit({ ...this.#envelope(now), kind: "heartbeat" }, signal, permitted, 1);
      stream.heartbeatAt = now;
      return true;
    } catch {
      // The server might have saved this heartbeat. Start a new stream at the next inventory.
      this.interrupt();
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
    const now = this.#clock.now();
    if (this.#blocked || now < this.#retryAt || signal.aborted || !permitted()) return;

    if (records.some((record) => "kind" in record)) {
      this.interrupt();
      this.#gap = true;
    }
    if (this.#stream?.heartbeatAt !== undefined && now - this.#stream.heartbeatAt >= 60_000) {
      this.interrupt();
    }

    try {
      if (!this.#stream) {
        const start = this.#state.startDeliveryStream(approval, this.#binding, now);
        const sentAt = new Date(start).toISOString();
        this.#stream = { id: randomUUID(), sequence: 0, startedAt: start };
        await this.#submit(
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
          this.#stream.sequence++;
          await this.#submit(
            {
              ...this.#envelope(now),
              kind: "observations",
              observations: observations.slice(start, start + HERDR_MAX_BATCH),
            },
            signal,
            permitted,
          );
          this.#state.acknowledge(
            approval,
            observations[Math.min(start + HERDR_MAX_BATCH - 1, observations.length - 1)]!.order,
          );
        }
      }
      const last = records.at(-1);
      if (last) this.#state.acknowledge(approval, last.order);
      this.#gap = false;

      const heartbeatAt = this.#clock.now();
      if (
        this.#stream.heartbeatAt === undefined ||
        heartbeatAt - this.#stream.heartbeatAt >= 25_000
      ) {
        this.#stream.sequence++;
        await this.#submit(
          {
            ...this.#envelope(heartbeatAt),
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
      if (!this.#blocked && !signal.aborted && permitted()) {
        this.#retryAt = this.#clock.now() + 8_000;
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
      sentAt: new Date(Math.max(now, stream.startedAt)).toISOString(),
    };
  }

  async #submit(
    input: HerdrSubmissionInput,
    signal: AbortSignal,
    permitted: () => boolean,
    attempts = 3,
  ) {
    const body = JSON.stringify(HerdrSubmissionInput.parse(input));
    if (Buffer.byteLength(body) > HERDR_MAX_BODY_BYTES) throw new Error("HERDR_INTAKE_LIMIT");
    for (let attempt = 0; attempt < attempts; attempt++) {
      if (signal.aborted || !permitted()) break;
      const status = await postAcknowledgment(this.#url, this.#credential, body, signal).catch(
        () => 0,
      );
      if (status === 401 || status === 403) {
        this.#blocked = true;
        this.#onBlocked?.();
        break;
      }
      if (signal.aborted || !permitted()) break;
      if (status === 204) return;
      if (status >= 400 && status < 500 && status !== 429) break;
      if (attempt + 1 < attempts) await this.#clock.wait(250 * 2 ** attempt, signal);
    }
    throw new Error("HERDR_INTAKE_UNAVAILABLE");
  }
}
