import { randomUUID } from "node:crypto";
import type { HerdrSubmissionInput } from "@devws/contracts/herdr-values";

type Baseline = Extract<HerdrSubmissionInput, { kind: "baseline" }>;
type Observation = Baseline["observations"][number];

export function herdrBaseline(
  agentSessions: string[] = [randomUUID(), randomUUID()],
  sentAt = new Date(Date.now() - 3_000).toISOString(),
): Baseline {
  return {
    version: 1,
    submissionId: randomUUID(),
    streamId: randomUUID(),
    sequence: 0,
    sentAt,
    kind: "baseline",
    gapBeforeBaseline: false,
    observations: agentSessions.map((agentSessionId, index) => ({
      provider: "herdr",
      agentSessionId,
      observationId: randomUUID(),
      observedAt: sentAt,
      agentType: "codex",
      status: index === 0 ? "working" : "blocked",
      order: index + 1,
    })),
  };
}

export function herdrSignal(
  { streamId }: Baseline,
  sequence: number,
  kind: "heartbeat" | "gap" = "heartbeat",
) {
  return {
    version: 1,
    submissionId: randomUUID(),
    streamId,
    sequence,
    kind,
    sentAt: new Date().toISOString(),
  } as const;
}

export function herdrObservation(
  baseline: Baseline,
  source: Observation,
  sequence: number,
  status: Observation["status"],
  observedAt: string,
) {
  return {
    ...herdrSignal(baseline, sequence),
    kind: "observations",
    observations: [{ ...source, status, observedAt, observationId: randomUUID() }],
  } as const;
}

export function herdrObservationBatch(
  baseline: Baseline,
  sources: Observation[],
  sequence: number,
  status: Observation["status"],
  sentAt = new Date().toISOString(),
) {
  return {
    ...herdrSignal(baseline, sequence),
    kind: "observations",
    sentAt,
    observations: sources.map((source) => ({
      ...source,
      status,
      observedAt: sentAt,
      observationId: randomUUID(),
    })),
  } as const;
}
