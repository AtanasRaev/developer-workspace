import { randomUUID } from "node:crypto";
import { herdrAgentStatuses } from "@devws/contracts/herdr-values";
import { herdrBaseline } from "./herdr-monitoring";

type Status = (typeof herdrAgentStatuses)[number];
type Reading = ReturnType<typeof herdrBaseline>["observations"][number];
type Step = {
  kind: "baseline" | "gap" | "observations" | "heartbeat";
  id: string;
  streamId: string;
  sequence: number;
  observations: Reading[];
  receivedAt: Date;
  sentAt: Date;
  gapBeforeBaseline: boolean;
  endedSessionIds: string[];
  attentionPositions: number[];
  finishedPositions: number[];
  conflict?: Step;
};

// One occupied slot. Each inventory can keep, end or replace its occupant.
// IDs are opaque. The seed determines every time, reading and identity change.
export function durableTrials(seed: number, count: number) {
  function pick<T>(values: readonly T[]): T {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return values[Math.floor((seed / 2 ** 32) * values.length)]!;
  }
  return Array.from({ length: count }, () => {
    const rows: Step[] = [];
    let agent = randomUUID();
    let streamId = randomUUID();
    let sequence = 0;
    function add(
      kind: Step["kind"],
      received: number,
      status?: Status,
      observed = received,
      gap = false,
      ended: string[] = [],
    ) {
      if (kind === "baseline") {
        streamId = randomUUID();
        sequence = 0;
      }
      const sentAt = new Date(Math.max(received, observed));
      const observations = status
        ? herdrBaseline([agent], new Date(observed).toISOString()).observations
        : [];
      if (status) {
        observations[0]!.slotId = "a".repeat(64);
        observations[0]!.status = status;
      }
      rows.push({
        kind,
        id: randomUUID(),
        streamId,
        sequence: sequence++,
        observations,
        receivedAt: new Date(received),
        sentAt,
        gapBeforeBaseline: gap,
        endedSessionIds: ended,
        attentionPositions: [],
        finishedPositions: [],
      });
    }
    let time = Date.UTC(2026, 11, 15, 12);
    add("baseline", time, pick(herdrAgentStatuses));
    add("heartbeat", ++time);
    for (let i = 0; i < 3; i++) {
      const beat = time;
      time += pick([10000, 45000, 75000]);
      const at = time + pick([0, 0, 5000]);
      const status = pick(herdrAgentStatuses);
      add("observations", time, status, at);
      time = at;
      const mode = pick([
        "keep",
        "keep",
        "keep",
        "replace",
        "end",
        "gap",
        "restart",
        "tie",
        "same",
        "expired",
      ] as const);
      if (mode !== "same" && pick([true, false]))
        add("observations", time, pick(herdrAgentStatuses), time - pick([0, 5000]));
      if (mode === "gap") add("gap", ++time);
      if (mode === "end" || mode === "replace") {
        const old = agent;
        if (mode === "end") add("baseline", ++time, undefined, time, false, [old]);
        agent = randomUUID();
      }
      // Conflicting ties are refused at intake. These ties must be accepted.
      if (mode !== "tie" && mode !== "same") time += 1000;
      if (mode === "expired") time = beat + 90000;
      const next = mode === "tie" ? "unknown" : mode === "same" ? status : pick(herdrAgentStatuses);
      add("baseline", time, next, time, mode === "restart");
      if (mode === "same") {
        const accepted = rows.at(-1)!;
        accepted.conflict = {
          ...accepted,
          id: randomUUID(),
          streamId: randomUUID(),
          observations: [
            {
              ...accepted.observations[0]!,
              observationId: randomUUID(),
              status: status === "blocked" ? "working" : "blocked",
            },
          ],
        };
      }
      time =
        mode === "expired"
          ? time + 1000
          : pick([time + 1000, beat + 89999, beat + 90000, beat + 90001]);
      add("heartbeat", time);
    }
    add("observations", time + 1000, "blocked");
    const checkedAt = new Date(time + 10000);
    return { rows, checkedAt, ...reference(rows, checkedAt) };
  });
}

// Score closed intervals separately from evidence that can cross an inventory.
// Only a heartbeat can confirm pending evidence. A transition belongs to its
// original receipt even if the heartbeat arrives too late to show the alert.
function reference(rows: Step[], checkedAt: Date) {
  const totals = new Map<
    string,
    {
      observations: number;
      attentionEvents: number;
      finishedTurns: number;
      observedMilliseconds: Record<Exclude<Status, "unknown">, number>;
    }
  >();
  let state: Reading | undefined;
  let ordered = true;
  let workingSince: Date | null = null;
  let alertAt: Date | null = null;
  let deadline: number | null = null;
  let start: number | null = null;
  function close(end: number) {
    if (!state || !ordered || start === null || state.status === "unknown") return;
    const total = totals.get(state.agentSessionId)!;
    total.observedMilliseconds[state.status] += Math.max(
      0,
      end - Math.max(start, Date.parse(state.observedAt)),
    );
  }
  const snapshots = rows.map((row) => {
    const now = row.receivedAt.getTime();
    const reading = row.observations[0];
    const baseline = row.kind === "baseline";
    if (baseline || row.kind === "gap") {
      close(now);
      if (start === null || row.gapBeforeBaseline || row.kind === "gap") deadline = null;
      start = null;
      if (
        row.gapBeforeBaseline ||
        !reading ||
        reading.agentSessionId !== state?.agentSessionId ||
        deadline === null ||
        now >= deadline
      ) {
        state = undefined;
        workingSince = alertAt = null;
      }
    }
    if (row.kind === "heartbeat") {
      if (deadline !== null && now >= deadline) {
        alertAt = null;
        workingSince = state?.status === "working" ? new Date(state.observedAt) : null;
      }
      start = now;
      deadline = now + 90000;
    }
    if (reading) {
      const { agentSessionId, status, observedAt } = reading;
      const at = Date.parse(observedAt);
      const total = totals.get(agentSessionId) ?? {
        observations: 0,
        attentionEvents: 0,
        finishedTurns: 0,
        observedMilliseconds: { working: 0, blocked: 0, idle: 0, done: 0 },
      };
      totals.set(agentSessionId, total);
      total.observations++;
      const last = state ? Date.parse(state.observedAt) : -Infinity;
      if (!baseline && (at < last || (at === last && status !== "unknown"))) {
        ordered = at === last && state?.status === status;
        if (!ordered) workingSince = null;
      } else {
        close(at);
        if (status !== "blocked" || (alertAt && now >= alertAt.getTime() + 90000)) alertAt = null;
        if (
          status === "blocked" &&
          state &&
          state.status !== "blocked" &&
          state.status !== "unknown" &&
          ordered
        ) {
          alertAt = new Date(at);
          row.attentionPositions = [1];
          total.attentionEvents++;
        }
        if (ordered && state?.status === "working" && status === "done" && at > last) {
          row.finishedPositions = [1];
          total.finishedTurns++;
        }
        workingSince = status === "working" ? (workingSince ?? new Date(at)) : null;
        state = reading;
        ordered = true;
      }
    }
    return {
      status: state?.status ?? null,
      workingSince,
      alertAt,
      carryUntil: baseline && deadline !== null && deadline > now ? new Date(deadline) : null,
      heartbeatDeadline: start === null ? null : new Date(start + 90000),
    };
  });
  close(checkedAt.getTime());
  return { snapshots, totals };
}
