import { HerdrReading, type HerdrMonitoring } from "@devws/contracts/herdr-monitoring";
import { HerdrSlotId } from "@devws/contracts/herdr-values";

type Reading = HerdrMonitoring["devices"][number]["readings"][number];
type Totals = HerdrMonitoring["devices"][number]["activity"]["byAgentType"][number];

export const freshnessMs = 90_000;
export const receiptClockSkewMs = 5_000;

export type ActivityRow = {
  sequence?: number;
  durableSessions?: boolean;
  baselineAttention?: number[];
  evidence?: boolean;
  coveredThrough?: Date | null;
  startedAt?: Date | null;
  id: string;
  countsOnly?: boolean;
  streamId: string;
  kind: "baseline" | "gap" | "heartbeat" | "observations";
  sentAt: Date;
  receivedAt: Date;
  observations: unknown[];
  attentionPositions: number[];
  finishedPositions: number[];
};

// Only the internal activity reader needs the slot marker. Never expose the slot in monitoring.
const ActivityReading = HerdrReading.extend({ slotId: HerdrSlotId.optional() });
export function sessionKey(
  streamId: string | undefined,
  id: string,
  type: string,
  durable: boolean,
) {
  return `${durable ? "durable" : streamId}:${id}:${type}`;
}

export type Identity = {
  key: string;
  agentSessionId: string;
  agentType: Reading["agentType"];
  streamId: string | null;
  durable: boolean;
};

export type Interval = {
  state: Exclude<Reading["status"], "unknown">;
  start: number;
  end: number;
};
export type Mark = { kind: "attention" | "finished"; at: number };

export type ActivityCollector = {
  observation: (session: Identity, at: number) => void;
  interval: (session: Identity, interval: Interval) => void;
  mark: (session: Identity, mark: Mark) => void;
};

export function summarizeHerdrActivity(
  ordered: ActivityRow[],
  windowStart: Date,
  checkedAt: Date,
  revokedAt?: Date | null,
  collector?: ActivityCollector,
  // History accepts late receipts and uses a half-open observation window.
  history?: { end: Date; boundaries: number[]; lookaheadMs: number },
) {
  type Sample = {
    at: number;
    durable: boolean;
    status: Reading["status"];
    agentType: Reading["agentType"];
  };
  const sessions = new Map<string, Totals>();
  const latestObservedAt = new Map<string, number>();
  const previous = new Map<string, Sample>();
  const startOfWindow = windowStart.getTime();
  const checked = checkedAt.getTime();
  const endOfWindow = history?.end.getTime() ?? Infinity;
  const cutoff = Math.min(checked, revokedAt?.getTime() ?? Infinity, endOfWindow);
  const countedThrough = new Map<string, number>();
  let streamId: string | undefined;
  let durableStream: boolean | undefined;
  let heartbeat: number | undefined;
  let freshSince: number | undefined;
  let baselineReceipt: number | undefined;
  let periodStart: number | undefined;
  let deviceTimeHighWater = -Infinity;
  let awaitingRenewal = false;
  let priorReceipt: number | undefined;
  let omittedHighWater: number | undefined;

  function totalFor(agentSessionId: string, agentType: Reading["agentType"], durable: boolean) {
    const key = sessionKey(streamId, agentSessionId, agentType, durable);
    const total = sessions.get(key) ?? {
      agentType,
      sessions: 1,
      observations: 0,
      attentionEvents: 0,
      finishedTurns: 0,
      observedMilliseconds: { idle: 0, working: 0, blocked: 0, done: 0 },
    };
    sessions.set(key, total);
    const identity = {
      key,
      agentSessionId,
      agentType,
      durable,
      streamId: durable ? null : streamId!,
    };
    return { total, identity };
  }

  function close(agent: string, sample: Sample, until: number) {
    if (sample.status === "unknown" || freshSince === undefined || heartbeat === undefined) return;
    const start = Math.max(sample.at, freshSince, countedThrough.get(agent) ?? startOfWindow);
    const end = Math.min(until, cutoff, heartbeat + freshnessMs);
    if (end > start) {
      countedThrough.set(agent, end);
      const { total, identity } = totalFor(agent, sample.agentType, sample.durable);
      total.observedMilliseconds[sample.status] += end - start;
      collector?.interval(identity, { state: sample.status, start, end });
    }
  }

  // A delayed gap or replacement can end coverage before a change we already
  // received. Keep each change's heartbeat limit until we know the period end.
  let intervals: { agent: string; sample: Sample; end: number }[] = [];

  function closePeriod(until: number, mode: "open" | "all" | "midnight" = "open") {
    // A receipt rollback or a missing baseline only interrupts open states.
    const boundary = mode === "open" ? cutoff : until;
    for (const { agent, sample, end } of intervals) close(agent, sample, Math.min(end, boundary));
    if (mode === "midnight") intervals = intervals.filter(({ end }) => end > until);
    else intervals.length = 0;
    for (const [agent, sample] of previous) close(agent, sample, until);
  }

  function observe(
    reading: Reading & { slotId?: string },
    row: ActivityRow,
    marks?: { attention: boolean; finished: boolean },
  ) {
    const { agentSessionId, status, agentType } = reading;
    // Monitoring can supply a partial prefix. Full history has the baseline flag.
    const durable = durableStream !== false && reading.slotId !== undefined;
    const at = Date.parse(reading.observedAt);
    deviceTimeHighWater = Math.max(deviceTimeHighWater, at);
    // Earlier evidence can supply a duration, but never a count.
    if (marks !== undefined && at >= startOfWindow && at <= checked && at < endOfWindow) {
      const { total, identity } = totalFor(agentSessionId, agentType, durable);
      total.observations++;
      collector?.observation(identity, at);
      if (marks.attention) {
        total.attentionEvents++;
        collector?.mark(identity, { kind: "attention", at });
      }
      if (marks.finished) {
        total.finishedTurns++;
        collector?.mark(identity, { kind: "finished", at });
      }
    }
    if (row.countsOnly || (periodStart !== undefined && at < periodStart)) return;
    const latest = latestObservedAt.get(agentSessionId) ?? omittedHighWater;
    const prior = previous.get(agentSessionId);
    // Match mark_herdr_attention. Unknown can clear a state at the same time.
    const inOrder = latest === undefined || at > latest || (status === "unknown" && at === latest);
    if (inOrder) latestObservedAt.set(agentSessionId, at);
    if (heartbeat === undefined && row.kind !== "baseline") {
      previous.delete(agentSessionId);
    } else if (inOrder) {
      if (prior?.agentType === agentType && heartbeat !== undefined) {
        intervals.push({
          agent: agentSessionId,
          sample: prior,
          end: Math.min(at, heartbeat + freshnessMs),
        });
      }
      previous.set(agentSessionId, { at, status, agentType, durable });
    } else if (prior?.at !== at || prior.status !== status || prior.agentType !== agentType) {
      previous.delete(agentSessionId);
    }
  }

  let day = 0;
  for (const row of ordered) {
    const received = row.receivedAt.getTime();
    // After the late receipt limit, a legacy type change must not erase
    // yesterday's open sample. Keep the stream and its heartbeat limits.
    while (
      history &&
      day < history.boundaries.length &&
      received > history.boundaries[day]! + history.lookaheadMs
    ) {
      closePeriod(history.boundaries[day++]!, "midnight");
    }
    const sent = row.sentAt.getTime();
    deviceTimeHighWater = Math.max(
      deviceTimeHighWater,
      sent,
      row.startedAt?.getTime() ?? -Infinity,
    );
    const coverageReceipt = heartbeat ?? baselineReceipt;
    const streamChanged = row.streamId !== streamId;
    const expired = coverageReceipt !== undefined && received >= coverageReceipt + freshnessMs;
    const reset = streamChanged || row.kind === "baseline";
    if (reset) {
      latestObservedAt.clear();
      durableStream = history ? row.durableSessions : undefined;
    }
    // A missing prefix may contain a newer reading for an unseeded
    // agent. Intake allows device time up to five seconds ahead.
    if (row.countsOnly || (reset && row.sequence)) {
      omittedHighWater = received + receiptClockSkewMs;
    }
    if (
      reset ||
      row.kind === "gap" ||
      expired ||
      (priorReceipt !== undefined && received < priorReceipt)
    ) {
      closePeriod(
        reset || row.kind === "gap" ? Math.min(received, sent) : received,
        row.kind === "gap" || row.kind === "baseline" ? "all" : "open",
      );
      previous.clear();
      heartbeat = undefined;
      freshSince = undefined;
      baselineReceipt = undefined;
      if (reset) periodStart = undefined;
      awaitingRenewal = !reset;
    }
    streamId = row.streamId;
    priorReceipt = received;
    if (row.kind === "baseline") {
      baselineReceipt = received;
      periodStart = deviceTimeHighWater;
    } else if (row.kind === "heartbeat") {
      // If the prefix is missing, this heartbeat might renew coverage.
      // Keep that upper bound separate so an older reading can still
      // interrupt an interval after a clock reversal.
      if (coverageReceipt === undefined && !awaitingRenewal && omittedHighWater !== undefined) {
        omittedHighWater = Math.max(omittedHighWater, deviceTimeHighWater);
        latestObservedAt.clear();
      }
      // A saved continuous period can include later heartbeats.
      heartbeat = Math.max(heartbeat ?? received, row.coveredThrough?.getTime() ?? received);
      freshSince ??= received;
      // The first retained heartbeat can be part of an earlier coverage period.
      if (awaitingRenewal) {
        periodStart = deviceTimeHighWater;
        awaitingRenewal = false;
      }
    }

    const attention = new Set(row.attentionPositions);
    if (history) for (const position of row.baselineAttention ?? []) attention.add(position);
    const finished = new Set(row.finishedPositions);
    for (const [index, value] of row.observations.entries()) {
      const parsed = ActivityReading.safeParse(value);
      if (parsed.success)
        observe(
          parsed.data,
          row,
          !row.evidence &&
            (history !== undefined || received >= startOfWindow) &&
            received <= checked
            ? { attention: attention.has(index + 1), finished: finished.has(index + 1) }
            : undefined,
        );
    }
  }
  closePeriod(checked);

  return { sessions };
}
