import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { summarizeHerdrActivity } from "@/modules/herdr/activity-core";
import {
  dayBounds,
  evidenceStart,
  type HistoryRow,
  summarizeHerdrDay,
} from "@/modules/herdr/history-day";
import { readDay, shiftTrial } from "../fixtures/herdr-history";
import { durableTrials } from "../fixtures/herdr-durable-model";

const today = dayBounds("2026-12-15", "UTC");
const yesterday = dayBounds("2026-12-14", "UTC");
const both = { ...yesterday, end: today.end };
const midnight = today.start.getTime();
const at = (seconds: number) => new Date(midnight + seconds * 1000);
const agent = randomUUID();
const stream = randomUUID();
const slotId = "b".repeat(64);

function row(
  kind: HistoryRow["kind"],
  sequence: number,
  received: number,
  status?: string,
  observed = received,
  streamId = stream,
): HistoryRow {
  return {
    id: randomUUID(),
    kind,
    sequence,
    streamId,
    receivedAt: at(received),
    sentAt: at(Math.max(observed, received)),
    durableSessions: kind === "baseline",
    observations: status
      ? [
          {
            agentSessionId: agent,
            agentType: "codex",
            status,
            observedAt: at(observed).toISOString(),
            slotId,
          },
        ]
      : [],
    attentionPositions: [],
    finishedPositions: [],
  };
}

function one(rows: HistoryRow[], bounds = today, checkedAt = at(30), revokedAt?: Date) {
  const result = summarizeHerdrDay(rows, bounds, checkedAt, revokedAt);
  expect(result.size).toBe(1);
  return [...result.values()][0]!;
}

it.each([
  ["2026-03-29", 23],
  ["2026-10-25", 25],
] as const)("uses both local date boundaries in Sofia on %s", (date, hours) => {
  const { start, end } = dayBounds(date, "Europe/Sofia");
  expect(end.getTime() - start.getTime()).toBe(hours * 3_600_000);
});

it("starts at the first instant of a date with no midnight", () => {
  expect(dayBounds("2018-11-04", "America/Sao_Paulo")).toMatchObject({
    start: new Date("2018-11-04T03:00:00Z"),
    end: new Date("2018-11-05T02:00:00Z"),
  });
});

const working = [row("baseline", 0, -60, "working"), row("heartbeat", 1, -50)];

it("cuts Working at midnight and stops at revocation", () => {
  expect(one(working, yesterday)).toMatchObject({
    working: 50000,
    noData: 10000,
    lastAt: midnight,
  });
  expect(one(working, today, at(30), at(17))).toMatchObject({
    firstAt: midnight,
    lastAt: midnight + 17000,
    working: 17000,
    observations: 0,
    noData: 0,
    intervals: [{ state: "working", start: midnight, end: midnight + 17000 }],
  });
});

it("uses a heartbeat after midnight for a state before midnight", () => {
  const rows = [...working, row("heartbeat", 2, 20)];
  expect(one(rows, today, at(100))).toMatchObject({ working: 100000, noData: 0 });
  expect(one([working[0]!, row("heartbeat", 1, 10)])).toMatchObject({
    firstAt: midnight + 10000,
    working: 20000,
  });
});

it("leaves out the overnight part of a gap and a whole day without evidence", () => {
  const next = randomUUID();
  const rows = [
    ...working,
    row("gap", 2, -12),
    row("baseline", 0, 10, "idle", 10, next),
    row("heartbeat", 1, 14, undefined, 14, next),
  ];
  expect(one(rows, yesterday)).toMatchObject({ working: 38000, noData: 10000 });
  expect(one(rows)).toMatchObject({ idle: 16000, noData: 4000 });
  expect(one(rows, both).noData).toBe(14000);
  expect(summarizeHerdrDay(rows.slice(0, 3), today, today.end).size).toBe(0);
  expect(summarizeHerdrDay([], today, today.end).size).toBe(0);
});

it.each([false, true])(
  "starts a new stream at midnight with gapBeforeBaseline=%s",
  (gapBeforeBaseline) => {
    const next = randomUUID();
    const base = {
      ...row("baseline", 0, 0, "done", 0, next),
      gapBeforeBaseline,
      finishedPositions: gapBeforeBaseline ? [] : [1],
    };
    const rows = [...working, base, row("heartbeat", 1, 3, undefined, 3, next)];
    expect(one(rows, yesterday)).toMatchObject({ working: 50000, finishedTurns: 0 });
    expect(one(rows)).toMatchObject({
      durable: true,
      streamId: null,
      done: 27000,
      idle: 0,
      noData: 3000,
      finishedTurns: Number(!gapBeforeBaseline),
    });
  },
);

it("assigns a finished turn received five seconds early to midnight once", () => {
  const turn = { ...row("observations", 2, -5, "done", 0), finishedPositions: [1] };
  const rows = [...working, turn, turn];
  expect(one(rows, yesterday)).toMatchObject({ observations: 1, finishedTurns: 0 });
  expect(one(rows)).toMatchObject({
    observations: 1,
    finishedTurns: 1,
    marks: [{ kind: "finished", at: midnight }],
  });
  expect(one(rows, yesterday, at(-1)).finishedTurns).toBe(0);
  expect(summarizeHerdrDay(rows, today, at(-1)).size).toBe(0);
});

it("counts a late change on its observation date, only after receipt", () => {
  const late = {
    ...row("observations", 4, 119, "blocked", -1),
    sentAt: at(59),
    attentionPositions: [1],
  };
  const rows = [...working, row("heartbeat", 2, -2), row("heartbeat", 3, 50), late];
  expect(one(rows, yesterday, at(118))).toMatchObject({ working: 50000, attentionEvents: 0 });
  expect(one(rows, yesterday, at(119))).toMatchObject({
    working: 49000,
    blocked: 1000,
    attentionEvents: 1,
  });
  expect(one(rows, today, at(119))).toMatchObject({
    blocked: 119000,
    observations: 0,
    attentionEvents: 0,
  });
});

it("keeps Unknown inside the evidence span and orders marks by observation time", () => {
  const base = {
    ...row("baseline", 0, 1, "blocked"),
    baselineAttention: [1],
    attentionPositions: [1],
  };
  expect(one([{ ...base, attentionPositions: [] }]).attentionEvents).toBe(1);
  const later = { ...row("observations", 3, 9, "done"), finishedPositions: [1] };
  const earlier = { ...row("observations", 4, 10, "blocked", 8), attentionPositions: [1] };
  const result = one([
    base,
    row("heartbeat", 1, 1),
    row("observations", 2, 5, "unknown"),
    later,
    earlier,
  ]);
  expect(result).toMatchObject({
    blocked: 4000,
    noData: 4000,
    firstAt: midnight + 1000,
    lastAt: midnight + 9000,
    attentionEvents: 2,
    finishedTurns: 1,
    marks: [
      { kind: "attention", at: midnight + 1000 },
      { kind: "attention", at: midnight + 8000 },
      { kind: "finished", at: midnight + 9000 },
    ],
  });
});

it("needs both the baseline flag and a slot to group a durable session", () => {
  const base = row("baseline", 0, 1, "working");
  for (const legacy of [
    { ...base, durableSessions: false },
    { ...base, observations: [{ ...(base.observations[0] as object), slotId: undefined }] },
  ]) {
    expect(one([legacy])).toMatchObject({
      key: stream + ":" + agent + ":codex",
      durable: false,
      streamId: stream,
    });
  }
});

it("keeps previous clock evidence and saved marks without replaying the previous durable inventory", () => {
  const next = randomUUID();
  const base = { ...row("baseline", 0, -10, "blocked", -10, next), baselineAttention: [1] };
  const rows = [...working, base, row("heartbeat", 1, -8, undefined, -8, next)];
  const from = evidenceStart(today.start, [working[0]!, base]);
  expect(from).toEqual(at(-15));
  expect(one(rows.filter((r) => r.receivedAt >= from))).toEqual(one(rows));
  expect(one(rows)).toMatchObject({ blocked: 30000, attentionEvents: 0 });
  const ahead = row("heartbeat", 2, -12, undefined, -7);
  const legacy = {
    ...base,
    durableSessions: false,
    observations: [{ ...(base.observations[0] as object), slotId: undefined }],
  };
  const reversal = [...working, ahead, legacy, rows[3]!];
  expect(
    summarizeHerdrDay(
      reversal.filter((r) => r.receivedAt >= from),
      today,
      at(30),
    ).size,
  ).toBe(0);
  expect(
    evidenceStart(today.start, [working[0]!, row("baseline", 0, -5, "blocked", 0, next)]),
  ).toEqual(at(-65));
  expect(evidenceStart(today.start, [])).toEqual(at(-5));
});

const states = ["working", "blocked", "done", "idle", "noData"] as const;
type Session = ReturnType<typeof one>;

function checkIntervals(session: Session) {
  const sums = { working: 0, blocked: 0, done: 0, idle: 0, noData: 0 };
  let previous = session.firstAt;
  for (const { start, end, state } of session.intervals) {
    if (start < previous || end <= start || end > session.lastAt)
      throw new Error("Overlapping or invalid interval");
    sums[state] += end - start;
    previous = end;
  }
  expect(session).toMatchObject(sums);
  expect(session.marks.filter((m) => m.kind === "finished")).toHaveLength(session.finishedTurns);
  expect(session.marks.filter((m) => m.kind === "attention")).toHaveLength(session.attentionEvents);
}

it.each([true, false])(
  "preserves time, marks and order at every cut (seed 69201, durable=%s)",
  (durable) => {
    for (const trial of durableTrials(69201, 12)) {
      // Move each receipt and observation boundary to midnight. Also cut inside each span.
      const times = [
        ...new Set(
          trial.rows.flatMap((r) => [
            r.receivedAt.getTime(),
            ...r.observations.map((o) => Date.parse(o.observedAt)),
          ]),
        ),
      ].sort((a, b) => a - b);
      for (const cut of times.flatMap((time, i) => [
        time,
        Math.floor((time + (times[i + 1] ?? trial.checkedAt.getTime())) / 2),
      ])) {
        const { rows, checkedAt } = shiftTrial(trial, cut, midnight, durable);
        const whole = summarizeHerdrDay(rows, both, checkedAt);
        const monitor = summarizeHerdrActivity(rows, both.start, checkedAt).sessions;
        const left = readDay(rows, yesterday, checkedAt);
        const right = readDay(rows, today, checkedAt);
        expect(new Set([...left.keys(), ...right.keys()])).toEqual(new Set(whole.keys()));
        expect(whole.size).toBe(monitor.size);
        for (const [key, session] of whole) {
          const earlier = left.get(key);
          const later = right.get(key);
          checkIntervals(session);
          if (earlier) checkIntervals(earlier);
          if (later) checkIntervals(later);
          const expected = monitor.get(key)!;
          expect(session).toMatchObject(expected.observedMilliseconds);
          if (durable)
            expect(session).toMatchObject(
              trial.totals.get(session.agentSessionId)!.observedMilliseconds,
            );
          for (const field of [
            ...states,
            "finishedTurns",
            "attentionEvents",
            "observations",
          ] as const) {
            expect((earlier?.[field] ?? 0) + (later?.[field] ?? 0)).toBe(session[field]);
          }
          expect([...(earlier?.marks ?? []), ...(later?.marks ?? [])]).toEqual(session.marks);
        }
      }
    }
  },
);

it.each([true, false])(
  "replays a covered prefix through expiry and reversal (seed 69201, durable=%s)",
  (durable) => {
    for (const trial of durableTrials(69201, 12)) {
      // The final inventory has a heartbeat followed by a reading. Move
      // both before midnight and continue the same stream across the cut.
      const lastBeat = trial.rows.at(-2)!;
      const { rows } = shiftTrial(trial, +lastBeat.receivedAt, +at(-300), durable);
      const beat = rows.at(-2)!;
      const next = (sequence: number, time: number, sent = time): HistoryRow => ({
        ...beat,
        id: randomUUID(),
        sequence: beat.sequence + sequence,
        receivedAt: at(time),
        sentAt: at(sent),
      });
      const omitted = [next(2, -240), next(3, -180, -175), next(4, -180, -181)];
      const compressed = rows.map((r) => (r === beat ? { ...r, coveredThrough: at(-180) } : r));
      for (const renewal of [-90.001, -90]) {
        const tail = [
          next(5, renewal),
          next(6, -30),
          next(7, 0),
          { ...next(8, 10), kind: "gap" as const },
        ];
        expect(readDay([...compressed, ...tail], today, today.end)).toEqual(
          readDay([...rows, ...omitted, ...tail], today, today.end),
        );
      }
    }
  },
);

it("keeps a closed day's quiet legacy time when the type changes after the receipt limit", () => {
  const rows = [
    ...working,
    row("heartbeat", 2, 30),
    row("heartbeat", 3, 100),
    row("observations", 4, 126, "idle"),
  ].map((r) => ({
    ...r,
    durableSessions: false,
    observations: r.observations.map((o) => ({
      ...(o as object),
      slotId: undefined,
      agentType: r.sequence === 4 ? "pi" : "codex",
    })),
  }));
  const key = stream + ":" + agent + ":codex";
  const first = readDay(rows, yesterday, at(150));
  expect(first.get(key)?.working).toBe(50000);
  expect(summarizeHerdrDay(rows, both, at(150)).get(key)?.working).toBe(first.get(key)?.working);
});

it("retains the rest of a closed interval and a later change past the midnight receipt limit", () => {
  const rows = [
    ...working,
    row("heartbeat", 2, 20),
    row("observations", 3, 30, "idle"),
    row("heartbeat", 4, 90),
    row("heartbeat", 5, 130),
  ];
  expect(one(rows, both, at(150))).toMatchObject({ working: 80000, idle: 120000 });
  expect(one(rows, today, at(150))).toMatchObject({ working: 30000, idle: 120000 });
});

it("orders tied receipts by baseline send time and then sequence", () => {
  const next = randomUUID();
  const base = { ...row("baseline", 0, 1, "working", -1), sentAt: at(-1) };
  const replacement = row("baseline", 0, 1, "idle", 1, next);
  const rows = [
    base,
    row("heartbeat", 1, 1),
    replacement,
    row("heartbeat", 1, 1, undefined, 1, next),
  ];
  expect(one([...rows].reverse())).toEqual(one(rows));
  expect(one(rows)).toMatchObject({ working: 0, idle: 29000 });
});
