import type { HistoryLane } from "@devws/contracts/herdr-history";
import { currentCounts, packAgents, prepareAgents } from "@/app/(app)/app/(overview)/agent-tracks";
import type { HerdrMonitoring } from "@devws/contracts/herdr-monitoring";
import { projectShare } from "@/lib/display";
import { describe, expect, it } from "vitest";
import type { DailyWork } from "@devws/contracts";
import { axis } from "@/components/app/herdr-history-data";
import {
  clip,
  clockMismatch,
  intervalSeconds,
  monthly,
  monthDates,
  segmentSizes,
  timeScale,
} from "@/app/(app)/app/(overview)/activity-data";

describe("daily and monthly work", () => {
  it("uses only the clipped seconds and checks the server total even when the day is shorter", () => {
    const bounds = axis("2026-03-01", "UTC", []);
    const parts = clip(
      [
        { startsAt: "2026-02-28T23:59Z", endsAt: "2026-03-01T00:02Z" },
        { startsAt: "2026-03-01T01:00Z", endsAt: "2026-03-01T02:00Z" },
      ],
      bounds,
    );
    expect(parts.map(intervalSeconds)).toEqual([120, 3600]);
    expect(clockMismatch(3720, bounds.dayMs, parts)).toBe(false);
    expect(clockMismatch(3721, bounds.dayMs, parts)).toBe(true);
    expect(clockMismatch(3719, bounds.dayMs, parts)).toBe(true);
    expect(clockMismatch(10, bounds.dayMs, [])).toBe(true);
    expect(clockMismatch(3720, bounds.dayMs)).toBe(false);
    expect(clockMismatch(86400, 23 * 3600000)).toBe(true);
  });
  it.each([
    ["Europe/Sofia", "2026-03-29", 23],
    ["Europe/Sofia", "2026-10-25", 25],
    ["Australia/Lord_Howe", "2026-04-05", 24.5],
    ["Australia/Lord_Howe", "2026-10-04", 23.5],
  ] as const)("keeps the chart in %s on %s", (zone, date, hours) => {
    const bounds = axis(date, zone, []);
    const parts = clip(
      [
        {
          startsAt: new Date(bounds.start - 60000).toISOString(),
          endsAt: new Date(bounds.end + 60000).toISOString(),
        },
      ],
      bounds,
    );
    expect(clockMismatch(hours * 3600, bounds.dayMs, parts)).toBe(false);
  });
  it("rounds exact half tenths up in the figures and the ring", () => {
    expect(projectShare(1001 * 60, 2000 * 60)).toBe("50.1%");
    expect(projectShare(1001 * 60 - 1, 2000 * 60)).toBe("50.0%");
    expect(projectShare(1, 2000)).toBe("0.1%");
  });
  it("keeps real endpoints and exact labels while reserving space only for positive segments", () => {
    expect([0, 2, 10, 9990, 9998, 10000].map((n) => projectShare(n, 10000))).toEqual([
      "0.0%",
      "<0.1%",
      "0.1%",
      "99.9%",
      ">99.9%",
      "100.0%",
    ]);
    expect(segmentSizes([0, 0.01, 0.02], 3.5)).toEqual([0, 3.5, 3.5]);
    expect(segmentSizes([75, 25], 1.25)).toEqual([75, 25]);
    const shares = segmentSizes([60, 39.99, 0.01], 1.25);
    expect(shares[2]).toBe(1.25);
    expect(shares.reduce((sum, n) => sum + n, 0)).toBeCloseTo(100);
  });
  it("fits a short day and a long day on round time scales", () => {
    expect(timeScale(1)).toEqual([0, 1, 2]);
    expect(timeScale(400)).toEqual([0, 120, 240, 360, 480]);
    expect(timeScale(21600)).toEqual([0, 7200, 14400, 21600]);
  });
  it("clips both ends in a zone east of UTC and leaves pauses outside the day empty", () => {
    const scale = axis("2026-03-01", "Pacific/Kiritimati", []);
    expect(
      clip(
        [
          { startsAt: "2026-02-28T09:30Z", endsAt: "2026-02-28T10:15Z" },
          { startsAt: "2026-03-01T09:00Z", endsAt: "2026-03-01T10:15Z" },
          { startsAt: "2026-03-01T10:30Z", endsAt: "2026-03-01T11:00Z" },
        ],
        scale,
      ),
    ).toEqual([
      { start: "2026-02-28T10:00:00.000Z", end: "2026-02-28T10:15:00.000Z" },
      { start: "2026-03-01T09:00:00.000Z", end: "2026-03-01T10:00:00.000Z" },
    ]);
  });
  it("keeps all saved seconds including server groups and excludes the preceding month", () => {
    expect(monthDates("2024-02").at(-1)).toBe("2024-02-29");
    const from = "2024-01-31",
      to = "2024-02-02",
      date = "2024-02-01";
    const report: DailyWork = {
      from,
      to,
      timeZone: "UTC",
      timeZoneFallback: false,
      totals: [
        { date: from, seconds: 9000 },
        { date, seconds: 11, billableSeconds: 5, nonBillableSeconds: 2, undecidedSeconds: 4 },
        { date: to, seconds: 2, billableSeconds: 2, nonBillableSeconds: 0, undecidedSeconds: 0 },
      ],
      projects: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "Ship",
          color: "blue",
          icon: null,
          archived: true,
          days: [
            { date: from, seconds: 9000 },
            { date, seconds: 10 },
          ],
        },
      ],
      otherProjects: [
        { date, seconds: 1 },
        { date: to, seconds: 2 },
      ],
    };
    const result = monthly(report, "2024-02");
    expect(result.total).toBe(13);
    expect(result.peak).toBe(11);
    expect(result.projects.map((p) => [p.label, p.values])).toEqual([
      ["Ship · Archived", [10, 0]],
      ["Other projects", [1, 2]],
    ]);
    expect(result.billing.map((p) => p.seconds)).toEqual([7, 2, 4]);
    const project = report.projects[0]!;
    project.name = "Other projects";
    project.archived = false;
    expect(monthly(report, "2024-02").projects.map((p) => p.label)).toEqual([
      "Other projects · 00000001",
      "Other projects",
    ]);
  });
});

it("counts only current readings and omits totals for incomplete lists", () => {
  const readings = [
    { status: "working" },
    { status: "blocked" },
    { status: "unknown" },
    { status: "idle" },
  ];
  const sample = {
    devices: [
      { coverage: "current", readings },
      { coverage: "stale", readings },
    ],
  } as HerdrMonitoring;
  expect(currentCounts(sample)).toBe("1 running · 1 waiting");
  expect(currentCounts({ ...sample, devicesTruncated: true })).toBeUndefined();
  sample.devices[0]!.readingsTruncated = true;
  expect(currentCounts(sample)).toBeUndefined();
  expect(currentCounts()).toBeUndefined();
});

it("keeps a twelve-pixel gap, preserves smaller gaps only in detail and uses current session identities", () => {
  const gap = {
    state: "noData" as const,
    start: "2026-03-01T00:00:00Z",
    end: "2026-03-01T00:12:00Z",
  };
  const old = {
    device: { id: "studio", name: "Studio", revoked: false },
    profile: null,
    streamId: "old",
    agentSessionId: "route",
    agentType: "codex",
    projects: [],
    marks: [],
    intervals: [gap],
  } satisfies HistoryLane;
  const durable = { ...old, streamId: null };
  const sample = {
    devices: [
      {
        id: "studio",
        streamId: "new",
        coverage: "current",
        readings: [{ agentType: "codex", agentSessionId: "route", status: "blocked" }],
      },
    ],
  } as HerdrMonitoring;
  const at = (t: number) => (t - Date.parse(gap.start)) / 6000000;
  const rows = prepareAgents([old, durable], sample, 100, at);
  expect(rows.map((r) => r.active)).toEqual([true, false]);
  expect(rows[0]!.pieces).toMatchObject([{ size: 12, label: "No observations", thin: false }]);
  sample.devices[0]!.coverage = "stale";
  const [first] = prepareAgents([durable], sample, 99, at);
  expect(first!.active).toBe(false);
  expect(first!.pieces).toHaveLength(0);
  expect(first!.exact).toMatchObject([gap]);
});

it("reserves the three overlapping rows for work and waiting and reuses a free row", () => {
  const states = ["done", "idle", "working", "waiting", "working", "idle"] as const;
  const time = (minute: number) => new Date(minute * 60000).toISOString();
  const lanes: HistoryLane[] = states.map((state, index) => ({
    device: { id: "studio", name: "Studio", revoked: false },
    profile: null,
    streamId: null,
    agentSessionId: String(index),
    agentType: "codex",
    projects: [],
    marks: [],
    intervals: [{ state, start: time(index === 5 ? 10 : 0), end: time(index === 5 ? 20 : 10) }],
  }));
  const rows = prepareAgents(lanes, undefined, 100, (t) => t / 1200000);
  expect(packAgents(rows).map(({ session, row }) => [session.lane.agentSessionId, row])).toEqual([
    ["2", 0],
    ["3", 1],
    ["4", 2],
    ["5", 0],
  ]);
  expect(rows).toHaveLength(6);
});
