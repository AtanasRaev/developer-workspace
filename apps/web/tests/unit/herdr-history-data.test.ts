import type { HistoryLane } from "@devws/contracts/herdr-history";
import { expect, it } from "vitest";
import {
  axis,
  barParts,
  navigation,
  strip,
  incompleteFigures,
  formatFigure,
  historyLabels,
  deviceChoice,
  reportLabel,
} from "@/components/app/herdr-history-data";
import { nameKey } from "@/components/app/name-key";

const zone = "Europe/Sofia";
it("keeps the stored spelling but distinguishes visually matching labels on every pass", () => {
  const names = [
    "Harbour Operations",
    "Harbour  Operations",
    " Harbour Operations ",
    "North",
    "NORTH",
    "Café",
    "Cafe\u0301",
    "all",
    " unASSIGNED ",
    "harbour  operations · 00000001",
  ];
  const items = names.map((name, i) => ({ id: String(i + 1).padStart(8, "0"), name }));
  const labels = historyLabels(items);
  expect([...labels.values()]).toEqual(items.map(({ id, name }) => name + " · " + id));
  const keys = ["All", "Unassigned", ...labels.values()].map(nameKey);
  expect(new Set(keys).size).toBe(names.length + 2);
});

it("uses the same short ID for an unnamed device in the list, group and lane", () => {
  const id = "abcd1234-0000-4000-8000-0000deadbeef";
  const lane = deviceChoice({ id, name: null, revoked: false });
  const group = deviceChoice({ key: id, label: id });
  expect(historyLabels([lane]).get(id)).toBe("abcd1234");
  expect(reportLabel(new Map(), group)).toBe("abcd1234 · deadbeef");
  expect(reportLabel(new Map(), lane)).toBe("abcd1234 · deadbeef");
  expect(deviceChoice({ key: id, label: "North" }).name).toBe("North");
});

it("uses the lane status for a device group missing from the list", () => {
  const id = "abcd1234-0000-4000-8000-0000deadbeef";
  const device = { id, name: null, revoked: true };
  const group = deviceChoice({ key: id, label: id }, [
    { device: { ...device, id: "other", revoked: false } },
    { device },
  ]);
  expect(reportLabel(new Map(), group)).toBe("abcd1234 · Revoked · deadbeef");
  expect(group).toEqual(deviceChoice(device));
});

it("keeps reserved words and copied suffixes distinct even when only the full ID differs", () => {
  const first = "10000000-0000-4000-8000-000000000001";
  const second = "20000000-0000-4000-8000-000000000001";
  const labels = historyLabels([
    { id: first, name: "Harbour" },
    { id: second, name: "Harbour" },
    { id: "00000002", name: "All" },
    { id: "00000003", name: "Unassigned" },
    { id: "00000004", name: "Lake" },
    { id: "00000005", name: "Lake" },
    { id: "00000006", name: "Lake · 00000004" },
  ]);
  expect(new Set(["All", "Unassigned", ...labels.values()]).size).toBe(9);
  expect(labels.get(first)).toBe("Harbour · " + first);
  expect(labels.get(second)).toBe("Harbour · " + second);
  expect(labels.get("00000002")).toBe("All · 00000002");
  expect(labels.get("00000003")).toBe("Unassigned · 00000003");
  expect(labels.get("00000006")).toBe("Lake · 00000004 · 00000006");
});

it("uses the status in the choice and gives a new report entry its own suffix", () => {
  const labels = historyLabels([
    { id: "a", name: "North" },
    { id: "c", name: "North" },
    { id: "b", name: "North", revoked: true },
    { id: "c", name: "East", archived: true },
  ]);
  expect([...labels.values()]).toEqual(["North", "East · Archived", "North · Revoked"]);
  expect(reportLabel(labels, { id: "b", name: "North" })).toBe("North · Revoked");
  expect(reportLabel(labels, { id: "100000007", name: "East", archived: true })).toBe(
    "East · Archived · 00000007",
  );
});

it("adds a stroke only to the short interval between two long idle intervals", () => {
  const at = (seconds: number) => new Date(Date.UTC(2026, 9, 5, 0, 0, seconds)).toISOString();
  const lane: Pick<HistoryLane, "intervals" | "marks"> = {
    intervals: [
      { start: at(0), end: at(3601), state: "idle" },
      { start: at(3601), end: at(3604), state: "working" },
      { start: at(3604), end: at(4000), state: "idle" },
    ],
    marks: [],
  };
  const { paths } = strip(lane, axis("2026-10-05", "UTC", []).position);
  expect(paths.idle.match(/M/g)).toHaveLength(2);
  expect(paths.short.idle).toBe("");
  expect(paths.short.working).toBe("M416.956 6v12");
});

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
