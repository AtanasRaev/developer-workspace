import { expect, it } from "vitest";
import {
  shortDuration,
  money,
  weekLabel,
  observationTime,
  shortDay,
  lastSeen,
  shortTime,
  overviewTime,
} from "@/lib/display";

it("keeps positive seconds visible and does not wrap at midnight", () => {
  expect([0, 1, 59, 60, 3599, 3600, 20580, 360000].map((s) => shortDuration(s))).toEqual([
    "0m",
    "<1m",
    "<1m",
    "1m",
    "59m",
    "1h 00m",
    "5h 43m",
    "100h 00m",
  ]);
});

it("shows seconds in exact durations and short labels on the axis", () => {
  expect([0, 5, 65, 3600, 20583].map((s) => shortDuration(s, "exact"))).toEqual([
    "0m",
    "5s",
    "1m 5s",
    "1h 00m",
    "5h 43m 3s",
  ]);
  expect(shortDuration(360062, "timer")).toBe("100:01:02");
  expect(weekLabel(4)).toBe("Mon–Thu");
  expect(shortDuration(3600, "axis")).toBe("1h");
});

it("rounds figures only and keeps currency precision in lists", () => {
  expect(money("0.00", "EUR")).toBe("€0");
  expect(money("12.50", "EUR")).toBe("€12.50");
  expect(money("12.00", "JPY")).toBe("¥12");
  expect(money("12.50", "EUR", "exact")).toBe("12.50 EUR");
  expect(money("2449.50", "EUR", "figure")).toBe("€2,450");
  expect(money("2449.50", "EUR")).toBe("€2,449.50");
  expect(money("9007199254740993.01", "USD")).toBe("$9,007,199,254,740,993.01");
  expect(money("1000", "JPY")).toBe("¥1,000");
  expect(money("700", "KRW")).toBe("₩700");
});

it("uses local days and elapsed minutes through clock changes", () => {
  expect(shortDay("2026-12-24", "2026-12-25")).toBe("Dec 24");
  expect(shortDay("2026-12-24", "2027-01-01")).toBe("Dec 24, 2026");
  const zone = "America/New_York";
  expect(observationTime("2027-01-01T04:59:37.123Z", "2027-01-01T05:01Z", zone)).toBe(
    "Dec 31, 2026 · 23:59:37.123 America/New_York (-05:00)",
  );
  expect(shortTime("2026-12-24T20:43:59Z", zone)).toBe("15:43");
  expect(lastSeen("2026-11-01T05:51Z", "2026-11-01T06:09Z", zone)).toBe("18m ago");
  expect(lastSeen("2026-03-08T06:51Z", "2026-03-08T07:09Z", zone)).toBe("18m ago");
  expect(lastSeen("2027-01-01T04:59Z", "2027-01-01T05:01Z", zone)).toBe("Yesterday");
  expect(lastSeen("2026-11-01T05:09Z", "2026-11-01T06:09Z", zone)).toBe("01:09");
  expect(lastSeen("2026-11-01T05:09Z", "2026-11-01T06:09Z", zone, overviewTime)).toBe(
    "01:09 GMT-4",
  );
  expect(observationTime("2026-11-01T06:09Z", "2026-11-01T06:09Z", zone, "second")).toContain(
    "01:09:00 GMT-5",
  );
  expect(overviewTime("2026-03-08T06:51Z", zone, "second")).toBe("01:51:00");
  expect(lastSeen("2026-11-01T06:09Z", "2026-11-01T06:09Z", zone)).toBe("just now");
});
