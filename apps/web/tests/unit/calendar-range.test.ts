import { expect, it } from "vitest";
import { calendarRange } from "@/lib/calendar-range";

const now = new Date("2026-03-01T22:15:00Z");
it.each([
  ["Europe/Sofia", "2026-03-29", "2026-03-28T22:00:00Z", 23],
  ["Europe/Sofia", "2026-10-25", "2026-10-24T21:00:00Z", 25],
  ["America/New_York", "2026-03-08", "2026-03-08T05:00:00Z", 23],
  ["America/New_York", "2026-11-01", "2026-11-01T04:00:00Z", 25],
  ["America/Sao_Paulo", "2018-11-04", "2018-11-04T03:00:00Z", 23],
  ["Pacific/Apia", "2011-12-30", "2011-12-30T10:00:00Z", 0],
] as const)(
  "uses the first instant of each date for %s on %s",
  (timeZone, date, instant, hours) => {
    const start = new Date(instant);
    expect(calendarRange(now, timeZone, { from: date, to: date })).toEqual({
      timeZone,
      timeZoneFallback: false,
      from: date,
      to: date,
      start,
      end: new Date(+start + hours * 3600000),
    });
  },
);

it("defaults to 30 local dates including today and accepts either limit alone", () => {
  expect(calendarRange(now, "Asia/Kathmandu", {})).toMatchObject({
    from: "2026-02-01",
    to: "2026-03-02",
  });
  expect(calendarRange(now, "America/Los_Angeles", { from: "2026-02-20" })).toMatchObject({
    from: "2026-02-20",
    to: "2026-03-01",
  });
  expect(calendarRange(now, "Unknown/Zone", { to: "2024-03-01" })).toEqual({
    from: "2024-02-01",
    to: "2024-03-01",
    timeZone: "UTC",
    timeZoneFallback: true,
    start: new Date("2024-02-01Z"),
    end: new Date("2024-03-02Z"),
  });
});

it("counts local dates even across a clock change and rejects reversed ranges", () => {
  const from = "2024-01-01";
  const range = (to: string) => calendarRange(now, "America/New_York", { from, to });
  expect(range("2024-12-31").end).toEqual(new Date("2025-01-01T05:00:00Z"));
  for (const to of ["2025-01-01", "2023-12-31"]) expect(() => range(to)).toThrow();
});
