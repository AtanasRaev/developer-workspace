import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { summarizeHerdrActivity } from "@/modules/herdr/activity";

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
    receivedAt: at(received),
    attentionPositions: [],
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

it("clips paired intervals at the window, the first heartbeat, and 90 seconds of observed state", () => {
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
    firstStream,
  );
  expect([...sessions.values()]).toEqual([
    {
      agentType: "codex",
      sessions: 1,
      observations: 2,
      attentionEvents: 0,
      observedMilliseconds: { working: 75_000, blocked: 15_000, idle: 0, done: 0 },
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
    firstStream,
  );
  expect([...result.sessions.values()][0]?.observedMilliseconds.working).toBe(80_000);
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
    next,
  );
  expect(
    [...result.sessions.values()].map(({ observedMilliseconds }) => observedMilliseconds),
  ).toEqual([
    { working: 89_000, blocked: 0, idle: 2_000, done: 0 },
    { working: 0, blocked: 0, idle: 2_000, done: 0 },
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
    firstStream,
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
      firstStream,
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
    firstStream,
  );
  expect([...sessions.values()][0]?.observedMilliseconds.working).toBe(0);
});

it("expires an alert 90 seconds after its marked reading despite a later Blocked reading", () => {
  const blocked = row("observations", 10, "blocked");
  blocked.attentionPositions = [1];
  const rows = [
    row("baseline", 0, "working"),
    row("heartbeat", 1),
    blocked,
    row("observations", 15, "working", 5),
    row("heartbeat", 80),
    row("observations", 95, "blocked"),
  ];
  expect(summarizeHerdrActivity(rows, at(0), at(99), firstStream).attention).toEqual([
    {
      receiptId: blocked.id,
      agentSessionId: agent,
      agentType: "codex",
      observedAt: at(10).toISOString(),
    },
  ]);
  expect(summarizeHerdrActivity(rows, at(0), at(100), firstStream).attention).toEqual([]);
});
