import type { HistoryLane } from "@devws/contracts/herdr-history";
import { expect, it } from "vitest";
import {
  axis,
  barParts,
  navigation,
  strip,
  incompleteFigures,
  formatFigure,
} from "@/components/app/herdr-history-data";

const zone = "Europe/Sofia";
it("limits unknown figures to incomplete dates, their period and the device limit", () => {
  const missing = [
    { date: "2026-10-05", reason: "tooLarge" as const },
    { date: "2026-10-06", reason: "pending" as const },
  ];
  expect(incompleteFigures([], false)).toBe(false);
  expect(incompleteFigures(missing, false)).toBe(true);
  expect(incompleteFigures(missing, false, "2026-10-05")).toBe(true);
  expect(incompleteFigures(missing, false, "2026-10-06")).toBe(true);
  expect(incompleteFigures(missing, false, "2026-10-07")).toBe(false);
  expect(incompleteFigures([], true)).toBe(true);
  expect(incompleteFigures([], true, "2026-10-07")).toBe(true);
});

it("keeps positive durations and counts, and replaces only incomplete zeros", () => {
  const totals = {
    workingMs: 0,
    waitingMs: 0,
    idleMs: 90000,
    doneMs: 0,
    noDataMs: 0,
    sessions: 1,
    finishedTurns: 0,
    attentionEvents: 0,
  };
  expect(formatFigure(totals, "workingMs", true)).toBe("Unknown");
  expect(formatFigure(totals, "finishedTurns", true)).toBe("Unknown");
  expect(formatFigure(totals, "workingMs", false)).toBe("0 s");
  expect(formatFigure(totals, "finishedTurns", false)).toBe("0");
  expect(formatFigure(totals, "idleMs", true)).toBe("1 min 30 s");
  expect(formatFigure(totals, "sessions", true)).toBe("1");
});

it.each([
  ["2026-03-29", 23],
  ["2026-03-30", 24],
  ["2026-10-25", 25],
] as const)("uses the real length of %s", (date, hours) => {
  const { start, end, position, dayMs, extended } = axis(date, zone, []);
  expect(dayMs).toBe(hours * 3600000);
  expect(extended).toBe(false);
  expect(+position(new Date((start + end) / 2).toISOString())).toBe(5000);
});

it("expands for earlier intervals and later marks, and sums only working time", () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 1, 1, hour)).toISOString();
  const lane = {
    intervals: (["working", "noData", "working", "waiting"] as const).map((state, i) => ({
      state,
      start: at(i - 4),
      end: at(i - 3),
    })),
    marks: [{ kind: "finished", time: at(24) }],
  } as HistoryLane;
  const { position, extended, start, end } = axis("2026-02-01", zone, [lane]);
  expect([start, end, extended]).toEqual([Date.parse(at(-4)), Date.parse(at(24)), true]);
  const { paths, working } = strip(lane, position);
  expect(working).toBe(7200000);
  expect(paths.working.match(/M/g)).toHaveLength(2);
  expect(paths.noData).toContain("M357.143");
  expect(paths.finished).toBe("M10000.000 0v10");
});

it("uses durations, including gaps, and ignores counts for the bar", () => {
  const totals = {
    workingMs: 0,
    waitingMs: 0,
    idleMs: 0,
    doneMs: 0,
    noDataMs: 0,
    sessions: 5,
    finishedTurns: 1,
    attentionEvents: 1,
  };
  expect(barParts(totals)).toEqual(Array(5).fill({ x: 0, width: 0 }));
  expect(
    barParts({ ...totals, workingMs: 20, waitingMs: 10, idleMs: 4, doneMs: 2, noDataMs: 4 }),
  ).toEqual([
    { x: 0, width: 50 },
    { x: 50, width: 25 },
    { x: 75, width: 10 },
    { x: 85, width: 5 },
    { x: 90, width: 10 },
  ]);
});

it("stops at the earliest month and local today, even at a leap day", () => {
  const clock = { asOf: "2025-03-30T22:00:00.000Z", timeZone: zone };
  expect(navigation({ ...clock, from: "2024-02-01", to: "2024-02-29" })).toEqual({
    earliest: "2024-02-29",
    today: "2025-03-31",
    previous: null,
    next: "2024-03-01",
  });
  expect(navigation({ ...clock, from: "2025-03-31", to: "2025-03-31" })).toMatchObject({
    next: null,
    previous: "2025-03-30",
  });
});
