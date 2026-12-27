import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { summarizeHerdrActivity } from "@/modules/herdr/activity";
import { durableTrials } from "../fixtures/herdr-durable-model";

type Row = Parameters<typeof summarizeHerdrActivity>[0][number];
type Status = "working" | "idle" | "blocked" | "done" | "unknown";

const origin = Date.parse("2026-12-15T12:00:00Z");
const at = (seconds: number) => new Date(origin + seconds * 1000);
const firstStream = randomUUID();
const agent = randomUUID();

function row(
  kind: Row["kind"],
  received: number,
  state?: Status,
  observed = received,
  streamId = firstStream,
): Row {
  return {
    id: randomUUID(),
    kind,
    streamId,
    sentAt: at(Math.max(observed, received)),
    receivedAt: at(received),
    attentionPositions: [],
    finishedPositions: [],
    observations: state
      ? [
          {
            agentSessionId: agent,
            agentType: "codex",
            status: state,
            observedAt: at(observed).toISOString(),
          },
        ]
      : [],
  };
}

it("clips intervals at the window, first heartbeat and check time", () => {
  const { sessions } = summarizeHerdrActivity(
    [
      row("baseline", 0, "working"),
      row("heartbeat", 10),
      row("heartbeat", 80),
      row("observations", 100, "blocked"),
      row("observations", 115, "idle"),
    ],
    at(15),
    at(120),
  );
  expect([...sessions.values()]).toEqual([
    {
      agentType: "codex",
      sessions: 1,
      observations: 2,
      attentionEvents: 0,
      finishedTurns: 0,
      observedMilliseconds: { working: 85_000, blocked: 15_000, idle: 5_000, done: 0 },
    },
  ]);

  const result = summarizeHerdrActivity(
    [
      row("baseline", 0, "working"),
      row("heartbeat", 10),
      row("heartbeat", 80),
      row("observations", 100, "blocked"),
    ],
    at(0),
    at(130),
  );
  expect([...result.sessions.values()][0]?.observedMilliseconds.working).toBe(90_000);
});

it("breaks pairs at freshness expiry, gaps, reconnects and timestamp regressions", () => {
  const next = randomUUID();
  const result = summarizeHerdrActivity(
    [
      row("baseline", 0, "working"),
      row("heartbeat", 1),
      row("observations", 90, "blocked"),
      row("observations", 91, "idle"),
      row("heartbeat", 92),
      row("observations", 95, "working"),
      row("observations", 96, "blocked", 94),
      row("observations", 97, "idle"),
      row("observations", 99, "unknown"),
      row("gap", 100),
      row("baseline", 102, "idle", 102, next),
      row("heartbeat", 103, undefined, 103, next),
      row("observations", 105, "done", 105, next),
    ],
    at(0),
    at(110),
  );
  expect(
    [...result.sessions.values()].map(({ observedMilliseconds }) => observedMilliseconds),
  ).toEqual([
    { working: 89_000, blocked: 1_000, idle: 2_000, done: 0 },
    { working: 0, blocked: 0, idle: 2_000, done: 5_000 },
  ]);
});

it("stops a duration at heartbeat expiry when the next observation is ahead of receipt time", () => {
  const { sessions } = summarizeHerdrActivity(
    [
      row("baseline", 0),
      row("heartbeat", 1),
      row("observations", 10, "working"),
      row("observations", 90, "idle", 94),
    ],
    at(0),
    at(96),
  );
  expect([...sessions.values()][0]?.observedMilliseconds.working).toBe(81_000);
});

it.each(["unknown", "working"] as const)(
  "clears the baseline state when %s arrives before the first heartbeat",
  (status) => {
    const { sessions } = summarizeHerdrActivity(
      [
        row("baseline", 0, "working"),
        row("observations", 1, status, status === "working" ? 0 : 1),
        row("heartbeat", 5),
        row("observations", 10, "idle"),
      ],
      at(0),
      at(10),
    );
    expect([...sessions.values()][0]?.observedMilliseconds.working).toBe(0);
  },
);

it("clears state on tied Unknown and ignores Working replayed at that time", () => {
  const { sessions } = summarizeHerdrActivity(
    [
      row("baseline", 0),
      row("heartbeat", 1),
      row("observations", 5, "working"),
      row("observations", 6, "unknown", 5),
      row("observations", 7, "working", 5),
      row("observations", 10, "blocked"),
    ],
    at(0),
    at(10),
  );
  expect([...sessions.values()][0]?.observedMilliseconds.working).toBe(0);
});

it("excludes pre-period readings from observed durations after a heartbeat renewal", () => {
  const renewal = { ...row("heartbeat", 100), sentAt: at(101) };
  const continuous = { ...row("heartbeat", 103), sentAt: at(104) };
  const { sessions } = summarizeHerdrActivity(
    [
      row("baseline", 0),
      row("heartbeat", 1),
      renewal,
      row("observations", 102, "working", 100.999),
      continuous,
      row("observations", 105, "idle", 101),
      row("observations", 106, "blocked", 106),
    ],
    at(0),
    at(106),
  );
  expect([...sessions.values()][0]).toMatchObject({
    observations: 3,
    observedMilliseconds: { working: 0, idle: 5_000 },
  });
});

it("keeps duration when an earlier heartbeat has left the summary window", () => {
  const renewal = { ...row("heartbeat", 80), sentAt: at(85) };
  const working = row("observations", 85, "working", 84);
  const idle = row("observations", 90, "idle");
  const bounded = [renewal, working, idle];
  const full = [row("baseline", 0), row("heartbeat", 1), ...bounded];

  for (const receipts of [full, bounded]) {
    const { sessions } = summarizeHerdrActivity(receipts, at(0), at(90));
    expect([...sessions.values()][0]?.observedMilliseconds.working).toBe(6_000);
  }
});

it.each(["herdr-core", "herdr"])(
  "counts the open 55 and 52 minute intervals for %s",
  (provider) => {
    const working = row("observations", 300, "working");
    const idle = row("observations", 480, "idle");
    working.observations = [
      { ...(working.observations[0] as object), provider, agentType: "claude" },
    ];
    idle.observations = [
      { ...(idle.observations[0] as object), provider, agentSessionId: randomUUID() },
    ];
    const rows = [row("baseline", 0)];
    for (let second = 0; second < 3600; second += 30) {
      rows.push(row("heartbeat", second));
      if (second === 300) rows.push(working);
      if (second === 360) {
        const repeated = row("observations", 376, "working");
        repeated.observations = [
          { ...(working.observations[0] as object), observedAt: at(376).toISOString() },
        ];
        rows.push(repeated);
      }
      if (second === 480) rows.push(idle);
    }
    expect([...summarizeHerdrActivity(rows, at(0), at(3600)).sessions.values()]).toMatchObject([
      { agentType: "claude", observations: 2, observedMilliseconds: { working: 3_300_000 } },
      { agentType: "codex", observations: 1, observedMilliseconds: { idle: 3_120_000 } },
    ]);
  },
);

it("counts a covered session without an observation and stops at the gap", () => {
  const prior = row("baseline", -80, "working");
  prior.attentionPositions = [1];
  const rows = [prior, row("heartbeat", -70), row("heartbeat", 10), row("gap", 20)];
  expect([...summarizeHerdrActivity(rows, at(0), at(90)).sessions.values()]).toEqual([
    {
      agentType: "codex",
      sessions: 1,
      observations: 0,
      attentionEvents: 0,
      finishedTurns: 0,
      observedMilliseconds: { idle: 0, working: 20000, blocked: 0, done: 0 },
    },
  ]);
});

it("ends a removed agent at a replacement baseline, even before its first heartbeat", () => {
  const next = randomUUID();
  const rows = [
    row("baseline", 0, "idle"),
    row("heartbeat", 2),
    row("baseline", 17, undefined, 15, next),
    row("heartbeat", 20, undefined, 20, next),
  ];
  rows[2]!.sentAt = at(15);
  expect([...summarizeHerdrActivity(rows, at(0), at(60)).sessions.values()]).toMatchObject([
    { observedMilliseconds: { idle: 13000 } },
  ]);
});

it.each([90, 91])(
  "does not revive a state after a heartbeat interval of %i seconds",
  (duration) => {
    const rows = [
      row("baseline", 0, "idle"),
      row("heartbeat", 1),
      row("heartbeat", 1 + duration),
      row("observations", 95, "unknown"),
      row("observations", 99, "working"),
    ];
    expect([...summarizeHerdrActivity(rows, at(0), at(100)).sessions.values()]).toMatchObject([
      { observations: 3, observedMilliseconds: { idle: 90000, working: 1000 } },
    ]);
  },
);

it("does not count the same time twice after a clock step or reset", () => {
  const rows = [
    row("baseline", 0, "working"),
    row("heartbeat", 0),
    row("observations", 10, "idle", 15),
    row("heartbeat", 9),
    row("baseline", 11, "working", 11),
    row("heartbeat", 12),
    row("observations", 13, "done", 15),
  ];
  expect([...summarizeHerdrActivity(rows, at(0), at(20)).sessions.values()]).toMatchObject([
    { observations: 4, observedMilliseconds: { working: 15000, idle: 0, done: 5000 } },
  ]);
});

it("breaks on conflicting ties and retains an identical repeat", () => {
  const rows = [
    row("baseline", 0, "working"),
    row("heartbeat", 1),
    row("observations", 2, "idle", 0),
    row("observations", 3, "done"),
    row("observations", 4, "done", 3),
  ];
  expect([...summarizeHerdrActivity(rows, at(0), at(10)).sessions.values()]).toMatchObject([
    { observedMilliseconds: { working: 0, done: 7000 } },
  ]);
});

it.each([17, 103, 20261226])("matches a second-by-second count for seed %i", (seed) => {
  let state = seed;
  const random = () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const statuses = ["working", "idle", "blocked", "done", "unknown"] as const;
  const sample = () => statuses[Math.floor(random() * statuses.length)]!;
  const rows: Row[] = [];
  const expected = { working: 0, idle: 0, blocked: 0, done: 0 };
  let stream = firstStream;
  let status: Status = "unknown";
  let remaining = 0;
  for (let second = -120; second < 3600; second++) {
    const p = random();
    if (second === -120 || p < 0.008) {
      stream = randomUUID();
      status = sample();
      rows.push(
        row("baseline", second, status, second, stream),
        row("heartbeat", second, undefined, second, stream),
      );
      remaining = 90;
    } else if (p < 0.013) {
      rows.push(row("gap", second, undefined, second, stream));
      remaining = 0;
    } else if (p < 0.038) {
      rows.push(row("heartbeat", second, undefined, second, stream));
      remaining = 90;
    } else if (p < 0.08) {
      status = sample();
      rows.push(row("observations", second, status, second, stream));
    }
    if (!remaining) status = "unknown";
    if (second >= 0 && status !== "unknown") expected[status] += 1000;
    if (remaining) remaining--;
    if (!remaining) status = "unknown";
  }
  const actual = { working: 0, idle: 0, blocked: 0, done: 0 };
  for (const session of summarizeHerdrActivity(rows, at(0), at(3600)).sessions.values()) {
    for (const key of Object.keys(actual) as (keyof typeof actual)[])
      actual[key] += session.observedMilliseconds[key];
  }
  expect(actual).toEqual(expected);
  const durable = rows.map((row) => ({
    ...row,
    observations: row.observations.map((sample) => ({
      ...(sample as object),
      slotId: "a".repeat(64),
    })),
  }));
  expect([...summarizeHerdrActivity(durable, at(0), at(3600)).sessions.values()]).toMatchObject([
    { sessions: 1, observedMilliseconds: expected },
  ]);
});

it("rejects a possible rollback at the start of incomplete history even after later recovery", () => {
  const rows = [
    { ...row("heartbeat", 0), sequence: 12 },
    row("observations", 1, "working", 0),
    row("observations", 5, "idle"),
    row("observations", 6, "done"),
  ];
  expect([...summarizeHerdrActivity(rows, at(0), at(10)).sessions.values()]).toMatchObject([
    { observations: 3, observedMilliseconds: { working: 0, idle: 0, done: 4000 } },
  ]);
});

it.each([
  { received: -1, observed: 0, count: 0 },
  { received: 0, observed: -1, count: 0 },
  { received: 0, observed: 0, count: 1 },
  { received: 10, observed: 10, count: 1 },
  { received: 10, observed: 11, count: 0 },
  { received: 11, observed: 10, count: 0 },
  { received: 1, observed: 1, evidence: true, count: 0 },
])(
  "counts a saved finished turn only inside the window ($received, $observed)",
  ({ received, observed, evidence, count }) => {
    const change = {
      ...row("observations", received, "done", observed),
      finishedPositions: [1],
      evidence,
    };
    const totals = summarizeHerdrActivity([change], at(0), at(10)).sessions;
    expect([...totals.values()].reduce((sum, total) => sum + total.finishedTurns, 0)).toBe(count);
  },
);

it("counts only readings in the window and clips a future reading at revocation", () => {
  const change = row("observations", 2, "blocked");
  change.attentionPositions = [1];
  const rows = [
    row("baseline", -4, "working"),
    row("heartbeat", -2),
    row("observations", 0, "idle", -1),
    change,
    row("observations", 6, "idle", 11),
  ];
  expect([...summarizeHerdrActivity(rows, at(0), at(10), at(8)).sessions.values()]).toMatchObject([
    {
      observations: 1,
      attentionEvents: 1,
      observedMilliseconds: { working: 0, idle: 2000, blocked: 6000 },
    },
  ]);
});

it("breaks an interval on a different type, including a tie", () => {
  for (const time of [0, 4]) {
    const other = row("observations", 4, "working", time);
    other.observations = [{ ...(other.observations[0] as object), agentType: "pi" }];
    const rows = [row("baseline", 0, "working"), row("heartbeat", 1), other];
    expect([...summarizeHerdrActivity(rows, at(0), at(10)).sessions.values()]).toMatchObject([
      { agentType: "codex", observedMilliseconds: { working: 0 } },
      { agentType: "pi", observedMilliseconds: { working: time ? 6000 : 0 } },
    ]);
  }
});

it("clips a gap at receipt and an expired heartbeat at expiry despite send time skew", () => {
  const delayed = { ...row("heartbeat", 100), sentAt: at(80) };
  const gap = row("gap", 120, undefined, 125);
  const rows = [
    row("baseline", 0, "working"),
    row("heartbeat", 1),
    delayed,
    row("observations", 105, "done"),
    gap,
  ];
  expect([...summarizeHerdrActivity(rows, at(0), at(150)).sessions.values()]).toMatchObject([
    { observedMilliseconds: { working: 90000, done: 15000 } },
  ]);
});

it("ends coverage on receipt rollback and rejects a pre-baseline change", () => {
  const rows = [
    row("baseline", 0, "working"),
    row("heartbeat", 1),
    row("observations", 5, "idle", -1),
    row("heartbeat", 4),
  ];
  expect([...summarizeHerdrActivity(rows, at(0), at(20)).sessions.values()]).toMatchObject([
    { observedMilliseconds: { working: 3000, idle: 0 } },
  ]);
});

it("counts overlapping device times only once if a stream starts mid-history", () => {
  const next = randomUUID();
  const rows = [
    row("baseline", 0, "working"),
    row("heartbeat", 0),
    row("observations", 10, "idle", 15),
    row("heartbeat", 11, undefined, 11, next),
    row("observations", 12, "done", 12, next),
  ];
  expect([...summarizeHerdrActivity(rows, at(0), at(20)).sessions.values()]).toMatchObject([
    { observedMilliseconds: { working: 15000, idle: 0 } },
    { observedMilliseconds: { done: 5000 } },
  ]);
});

it("breaks an interval when the same state arrives with an earlier time", () => {
  const rows = [
    row("baseline", 0),
    row("heartbeat", 1),
    row("observations", 5, "working"),
    row("observations", 6, "working", 4),
    row("observations", 10, "done"),
  ];
  expect([...summarizeHerdrActivity(rows, at(0), at(12)).sessions.values()]).toMatchObject([
    { observedMilliseconds: { working: 0, done: 2000 } },
  ]);
});

it("closes a covered interval at a fast reading received before the hour", () => {
  const rows = [
    row("baseline", -40, "working"),
    row("heartbeat", -30),
    row("observations", -1, "idle", 4),
  ];
  expect([...summarizeHerdrActivity(rows, at(0), at(10)).sessions.values()]).toMatchObject([
    { observations: 0, observedMilliseconds: { working: 4000, idle: 6000 } },
  ]);
});

it("keeps the allowance for missing receipts separate from the period start", () => {
  const next = randomUUID();
  const rows = [
    { ...row("heartbeat", 10), sequence: 12 },
    row("baseline", 11, undefined, 11, next),
    row("heartbeat", 12, undefined, 12, next),
    row("observations", 16, "working", 16, next),
    row("observations", 17, "working", 14, next),
  ];
  expect([...summarizeHerdrActivity(rows, at(0), at(102)).sessions.values()]).toMatchObject([
    { observations: 2, observedMilliseconds: { working: 0 } },
  ]);
});

it("allows for renewal at the first heartbeat after missing receipts", () => {
  const rows = [
    { ...row("observations", 0, "unknown"), sequence: 14 },
    row("heartbeat", 60),
    row("observations", 61, "working", 50),
  ];
  expect([...summarizeHerdrActivity(rows, at(0), at(150)).sessions.values()]).toMatchObject([
    { observations: 2, observedMilliseconds: { working: 0 } },
  ]);
});

it.each(["gap", "baseline"] as const)("clips a fast reading at the next %s", (kind) => {
  const rows = [
    row("baseline", 0, "working"),
    row("heartbeat", 1),
    row("observations", 10, "idle", 15),
    row("heartbeat", 11),
    row(kind, 12, undefined, 12, kind === "gap" ? firstStream : randomUUID()),
  ];
  expect([...summarizeHerdrActivity(rows, at(0), at(20)).sessions.values()]).toMatchObject([
    { observedMilliseconds: { working: 11000, idle: 0 } },
  ]);
});

it("ends coverage at the send time of a delayed gap", () => {
  const rows = [
    row("baseline", 0, "working"),
    row("heartbeat", 1),
    { ...row("gap", 60), sentAt: at(10) },
  ];
  expect([...summarizeHerdrActivity(rows, at(0), at(70)).sessions.values()]).toMatchObject([
    { observedMilliseconds: { working: 9000 } },
  ]);
});

it("clips a fast reading at the check time before revocation", () => {
  const rows = [
    row("baseline", 0, "working"),
    row("heartbeat", 1),
    row("observations", 10, "idle", 15),
  ];
  expect([...summarizeHerdrActivity(rows, at(0), at(11), at(20)).sessions.values()]).toMatchObject([
    { observations: 1, observedMilliseconds: { working: 10000, idle: 0 } },
  ]);
});

it("matches independent legacy session maps with offsets, reversals, gaps and expiry (61401)", () => {
  let seed = 61401;
  const pick = (n: number) =>
    Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n);
  const agents = [agent, randomUUID()];
  for (let trial = 0; trial < 320; trial++) {
    const rows: Row[] = [];
    const expected = new Map();
    for (let i = 0; i < 3; i++) {
      const stream = randomUUID();
      const start = i * 240;
      const skew = [-8, 0, 4][pick(3)]!;
      const beat = start + 10 + pick(10);
      const change = beat + 20 + pick(10);
      const renewed = change + 10;
      const end = renewed + 20 + pick(30);
      const gap = pick(2) === 1;
      const statuses = ["idle", "blocked", "done"] as const;
      const status = statuses[pick(statuses.length)]!;
      const baseline = row("baseline", start, "working", start + skew, stream);
      baseline.sentAt = at(start + skew);
      const update = row("observations", change, status, change + skew, stream);
      update.sentAt = at(change + skew);
      const late = row("observations", renewed + 5, undefined, undefined, stream);
      for (const [index, id] of agents.entries()) {
        const reversed = pick(2) === 0;
        if (index) {
          for (const batch of [baseline, update])
            batch.observations.push({ ...(batch.observations[0] as object), agentSessionId: id });
        }
        if (status === "blocked") update.attentionPositions.push(index + 1);
        if (status === "done") update.finishedPositions.push(index + 1);
        if (reversed)
          late.observations.push({
            ...(update.observations[index] as object),
            observedAt: at(change + skew - 1).toISOString(),
          });
        // Evaluate each closed interval directly. A reversed reading invalidates
        // only the open interval. Without an explicit gap the last heartbeat expires.
        const duration = { working: (change + skew - beat) * 1000, idle: 0, blocked: 0, done: 0 };
        if (!reversed)
          duration[status] =
            ((gap ? end + Math.min(0, skew) : renewed + 90) - change - skew) * 1000;
        expected.set(`${stream}:${id}:codex`, {
          agentType: "codex",
          sessions: 1,
          observations: reversed ? 3 : 2,
          finishedTurns: status === "done" ? 1 : 0,
          attentionEvents: status === "blocked" ? 1 : 0,
          observedMilliseconds: duration,
        });
      }
      rows.push(
        baseline,
        row("heartbeat", beat, undefined, beat, stream),
        update,
        row("heartbeat", renewed, undefined, renewed, stream),
        late,
      );
      if (gap) rows.push({ ...row("gap", end, undefined, end, stream), sentAt: at(end + skew) });
    }
    expect(summarizeHerdrActivity(rows, at(-10), at(720)).sessions).toEqual(expected);
  }
});

it("matches 2,000 durable histories with independent covered intervals (62301)", () => {
  for (const [index, { rows, checkedAt, totals }] of durableTrials(62301, 2000).entries()) {
    const { sessions } = summarizeHerdrActivity(rows, at(-1), checkedAt);
    expect(sessions.size).toBe(totals.size);
    for (const [id, total] of totals) {
      expect(sessions.get(`durable:${id}:codex`), `trial ${index}`).toEqual({
        agentType: "codex",
        sessions: 1,
        ...total,
      });
    }
  }
});

it("uses the slot in a partial monitor stream even when the heartbeat has a false baseline flag", () => {
  const reading = row("observations", 2, "working");
  reading.observations = [{ ...(reading.observations[0] as object), slotId: "a".repeat(64) }];
  const { sessions } = summarizeHerdrActivity(
    [
      { ...row("heartbeat", 1), sequence: 1, durableSessions: false },
      { ...reading, sequence: 2 },
    ],
    at(0),
    at(3),
  );
  expect([...sessions.keys()]).toEqual([`durable:${agent}:codex`]);
});

it("counts only the supplied monitor positions on a durable baseline", () => {
  const base = row("baseline", 0, "blocked");
  base.observations = [{ ...(base.observations[0] as object), slotId: "a".repeat(64) }];
  const { sessions } = summarizeHerdrActivity(
    [{ ...base, durableSessions: true, baselineAttention: [1] }],
    at(0),
    at(3),
  );
  expect(sessions.get(`durable:${agent}:codex`)?.attentionEvents).toBe(0);
});
