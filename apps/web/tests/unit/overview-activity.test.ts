import { describe, expect, it } from "vitest";
import type { DailyWork } from "@devws/contracts";
import { axis } from "@/components/app/herdr-history-data";
import { clip, monthly, monthDates, timeScale } from "@/app/(app)/app/(overview)/activity-data";

describe("daily and monthly work", () => {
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
