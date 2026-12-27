import { Temporal } from "@js-temporal/polyfill";
import {
  type ActivityRow,
  type Identity,
  type Interval,
  type Mark,
  receiptClockSkewMs,
  summarizeHerdrActivity,
} from "./activity-core.ts";

export type HistoryRow = Omit<
  ActivityRow,
  "evidence" | "countsOnly" | "coveredThrough" | "startedAt"
> & {
  sequence: number;
  durableSessions: boolean;
};

type Bounds = { start: Date; end: Date; timeZone: string };

export function dayBounds(date: string, timeZone: string): Bounds {
  const local = Temporal.PlainDate.from(date);
  // Without a time, Temporal selects the first instant even if midnight is missing.
  const startOf = (day: Temporal.PlainDate) =>
    new Date(day.toZonedDateTime(timeZone).epochMilliseconds);
  return { start: startOf(local), end: startOf(local.add({ days: 1 })), timeZone };
}

// Allow 60 s from observation to send and 60 s from send to receipt, plus
// 5 s of clock skew. This also covers the 90 s heartbeat deadline. A later
// heartbeat cannot extend a period that has already expired.
export const historyLookaheadMs = 125_000;

// Query the last baseline strictly before start - 5 s. A receipt at that
// limit can already contain a mark at midnight. Read from the returned time
// inclusive. Only prior sends above the baseline time can raise its period
// start. Each such receipt is later than baseline.sentAt - 5 s.
// A baseline closes all samples, including durable ones. The saved baseline
// marks already include transitions from the previous stream.
export function evidenceStart(
  start: Date,
  baselines: readonly Pick<HistoryRow, "sentAt" | "receivedAt">[],
) {
  const limit = start.getTime() - receiptClockSkewMs;
  let latest: Date | undefined;
  for (const baseline of baselines) {
    if (baseline.receivedAt.getTime() < limit && (!latest || baseline.sentAt > latest))
      latest = baseline.sentAt;
  }
  return new Date(latest ? latest.getTime() - receiptClockSkewMs : limit);
}

function orderedReceipts(rows: readonly HistoryRow[], bounds: Bounds, checkedAt: Date) {
  const until = Math.min(checkedAt.getTime(), bounds.end.getTime() + historyLookaheadMs);
  const receipts = new Map<string, HistoryRow>();
  const baselines = new Map<string, number>();
  for (const row of rows) {
    if (row.receivedAt.getTime() > until) continue;
    receipts.set(row.id, row);
    if (row.kind === "baseline") baselines.set(row.streamId, row.sentAt.getTime());
  }
  const ordered: ActivityRow[] = [];
  let priorHigh = -Infinity;
  for (const row of receipts.values()) {
    // A partial stream before the first baseline supplies only the device clock.
    if (!baselines.has(row.streamId)) priorHigh = Math.max(priorHigh, row.sentAt.getTime());
    else ordered.push(row);
  }
  ordered.sort(
    (a, b) => baselines.get(a.streamId)! - baselines.get(b.streamId)! || a.sequence! - b.sequence!,
  );
  if (ordered[0] && Number.isFinite(priorHigh))
    ordered[0] = { ...ordered[0], startedAt: new Date(priorHigh) };
  return ordered;
}

type Evidence = Interval | { start: number; end: number };
type Details = Identity & { evidence: Evidence[]; marks: Mark[] };

// Keep gaps local to each calendar date even when comparing a pair of days
// with one uninterrupted replay.
function midnights({ start, end, timeZone }: Bounds) {
  const result: number[] = [];
  let date = Temporal.Instant.fromEpochMilliseconds(start.getTime())
    .toZonedDateTimeISO(timeZone)
    .toPlainDate();
  for (;;) {
    date = date.add({ days: 1 });
    const next = date.toZonedDateTime(timeZone).epochMilliseconds;
    if (next >= end.getTime()) return result;
    result.push(next);
  }
}

function timeline(evidence: Evidence[], boundaries: number[]) {
  evidence.sort((a, b) => a.start - b.start);
  const firstAt = evidence[0]!.start;
  let lastAt = firstAt;
  let lastEvidence = firstAt;
  let noData = 0;
  const observationTimes: number[] = [];
  const intervals: (Interval | { state: "noData"; start: number; end: number })[] = [];
  for (const point of evidence) {
    if (point.start > lastAt && !boundaries.some((at) => lastEvidence < at && at <= point.start)) {
      intervals.push({ state: "noData", start: lastAt, end: point.start });
      noData += point.start - lastAt;
    }
    if ("state" in point) intervals.push(point);
    else observationTimes.push(point.start);
    // An interval ends at an exclusive limit. A reading is a single instant.
    lastEvidence = Math.max(lastEvidence, point.start, point.end - 1);
    lastAt = Math.max(lastAt, point.end);
  }
  return { firstAt, lastAt, intervals, noData, observationTimes };
}

export function summarizeHerdrDay(
  rows: readonly HistoryRow[],
  bounds: Bounds,
  checkedAt: Date,
  revokedAt?: Date | null,
) {
  const details = new Map<string, Details>();
  function session(identity: Identity): Details {
    let entry = details.get(identity.key);
    if (!entry) {
      entry = { ...identity, evidence: [], marks: [] };
      details.set(identity.key, entry);
    }
    return entry;
  }
  const boundaries = midnights(bounds);
  const { sessions } = summarizeHerdrActivity(
    orderedReceipts(rows, bounds, checkedAt),
    bounds.start,
    checkedAt,
    revokedAt,
    {
      observation(identity, at) {
        session(identity).evidence.push({ start: at, end: at });
      },
      interval(identity, interval) {
        session(identity).evidence.push(interval);
      },
      mark(identity, mark) {
        session(identity).marks.push(mark);
      },
    },
    { end: bounds.end, boundaries, lookaheadMs: historyLookaheadMs },
  );
  return new Map(
    Array.from(details, ([key, { evidence, marks, ...identity }]) => {
      const { observations, observedMilliseconds, attentionEvents, finishedTurns } =
        sessions.get(key)!;
      return [
        key,
        {
          ...identity,
          observations,
          ...observedMilliseconds,
          attentionEvents,
          finishedTurns,
          ...timeline(evidence, boundaries),
          marks: marks.sort((a, b) => a.at - b.at),
        },
      ];
    }),
  );
}
