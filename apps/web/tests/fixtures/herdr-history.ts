import {
  evidenceStart,
  historyLookaheadMs,
  type HistoryRow,
  summarizeHerdrDay,
} from "@/modules/herdr/history-day";
import type { durableTrials } from "./herdr-durable-model";

export function readDay(
  rows: HistoryRow[],
  bounds: Parameters<typeof summarizeHerdrDay>[1],
  checkedAt: Date,
) {
  const from = evidenceStart(
    bounds.start,
    rows.filter((r) => r.kind === "baseline"),
  );
  const until = bounds.end.getTime() + historyLookaheadMs;
  const input = rows.filter((r) => r.receivedAt >= from && r.receivedAt.getTime() <= until);
  return summarizeHerdrDay(input.reverse(), bounds, checkedAt);
}

export function shiftTrial(
  trial: ReturnType<typeof durableTrials>[number],
  cut: number,
  midnight: number,
  durable: boolean,
) {
  const shift = (date: Date) => new Date(midnight + date.getTime() - cut);
  const checkedAt = shift(trial.checkedAt);
  const rows = trial.rows.map((r) => ({
    ...r,
    durableSessions: durable && r.kind === "baseline",
    receivedAt: shift(r.receivedAt),
    sentAt: shift(r.sentAt),
    observations: r.observations.map((o) => ({
      ...o,
      slotId: durable ? o.slotId : undefined,
      observedAt: shift(new Date(o.observedAt)).toISOString(),
    })),
  }));
  return { rows, checkedAt };
}
