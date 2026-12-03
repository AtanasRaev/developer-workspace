import { describe, expect, it } from "vitest";
import { resolveCalendarWeek } from "@/modules/time-tracking/calendar-dates";

const databaseNow = new Date("2026-03-01T18:20:00Z");

function ranges(week: Awaited<ReturnType<typeof resolveCalendarWeek>>, date: string) {
  return week.days
    .find((day) => day.date === date)!
    .ranges.map(({ start, end }) => [start.toISOString(), end.toISOString()]);
}

describe("calendar dates", () => {
  it("uses the database sample in the saved time zone and returns a Monday-to-Sunday week", async () => {
    const week = await resolveCalendarWeek(undefined, databaseNow, "Asia/Kathmandu");
    expect(week).toMatchObject({
      timeZone: "Asia/Kathmandu",
      timeZoneFallback: false,
      today: "2026-03-02",
      selectedDate: "2026-03-02",
      startDate: "2026-03-02",
      endDate: "2026-03-08",
      previousDate: "2026-02-23",
      nextDate: "2026-03-09",
    });
    expect(week.days.map(({ date }) => date)).toEqual([
      "2026-03-02",
      "2026-03-03",
      "2026-03-04",
      "2026-03-05",
      "2026-03-06",
      "2026-03-07",
      "2026-03-08",
    ]);
    expect(ranges(week, "2026-03-02")).toEqual([
      ["2026-03-01T18:15:00.000Z", "2026-03-02T18:15:00.000Z"],
    ]);
  });

  it("falls back to UTC for an unavailable time zone and keeps the selected date", async () => {
    const week = await resolveCalendarWeek("2024-02-29", databaseNow, "Asia/Unavailable");
    expect(week).toMatchObject({
      timeZone: "UTC",
      timeZoneFallback: true,
      today: "2026-03-01",
      selectedDate: "2024-02-29",
      startDate: "2024-02-26",
      endDate: "2024-03-03",
      previousDate: "2024-02-22",
      nextDate: "2024-03-07",
    });
    expect(ranges(week, "2024-02-29")).toEqual([
      ["2024-02-29T00:00:00.000Z", "2024-03-01T00:00:00.000Z"],
    ]);
  });

  it("resolves a constant numeric offset without dropping the saved spelling", async () => {
    const week = await resolveCalendarWeek("2025-01-01", databaseNow, "+0545");
    expect(week).toMatchObject({
      timeZone: "+0545",
      timeZoneFallback: false,
      startDate: "2024-12-30",
      endDate: "2025-01-05",
    });
    expect(ranges(week, "2025-01-01")).toEqual([
      ["2024-12-31T18:15:00.000Z", "2025-01-01T18:15:00.000Z"],
    ]);
  });

  it.each([
    ["2024-03-31", "2024-03-30T22:00:00.000Z", "2024-03-31T21:00:00.000Z"],
    ["2024-10-27", "2024-10-26T21:00:00.000Z", "2024-10-27T22:00:00.000Z"],
  ])(
    "coalesces a Sofia offset change within %s into a continuous day",
    async (date, start, end) => {
      const week = await resolveCalendarWeek(date, databaseNow, "Europe/Sofia");
      expect(ranges(week, date)).toEqual([[start, end]]);
    },
  );

  it("keeps disjoint spans when a clock change revisits the preceding date", async () => {
    const week = await resolveCalendarWeek("1988-10-30", databaseNow, "America/St_Johns");
    expect(ranges(week, "1988-10-29")).toEqual([
      ["1988-10-29T01:30:00.000Z", "1988-10-30T01:30:00.000Z"],
      ["1988-10-30T01:31:00.000Z", "1988-10-30T03:30:00.000Z"],
    ]);
    expect(ranges(week, "1988-10-30")).toEqual([
      ["1988-10-30T01:30:00.000Z", "1988-10-30T01:31:00.000Z"],
      ["1988-10-30T03:30:00.000Z", "1988-10-31T03:30:00.000Z"],
    ]);
  });

  it("gives a skipped date no instant ranges", async () => {
    const week = await resolveCalendarWeek("2011-12-30", databaseNow, "Pacific/Apia");
    expect(week.selectedDate).toBe("2011-12-30");
    expect(ranges(week, "2011-12-30")).toEqual([]);
    expect(ranges(week, "2011-12-29")).toEqual([
      ["2011-12-29T10:00:00.000Z", "2011-12-30T10:00:00.000Z"],
    ]);
    expect(ranges(week, "2011-12-31")).toEqual([
      ["2011-12-30T10:00:00.000Z", "2011-12-31T10:00:00.000Z"],
    ]);
  });

  it("keeps second-level boundaries for a skipped date before 1847", async () => {
    const week = await resolveCalendarWeek("1844-12-31", databaseNow, "Asia/Manila");
    expect(ranges(week, "1844-12-31")).toEqual([]);
    expect(ranges(week, "1844-12-30")).toEqual([
      ["1844-12-30T15:56:08.000Z", "1844-12-31T15:56:08.000Z"],
    ]);
    expect(ranges(week, "1845-01-01")).toEqual([
      ["1844-12-31T15:56:08.000Z", "1845-01-01T15:56:08.000Z"],
    ]);
  });

  it("uses the proleptic Gregorian date for an IANA alias before the Gregorian reform", async () => {
    const week = await resolveCalendarWeek("1582-10-10", databaseNow, "US/Eastern");
    expect(week).toMatchObject({
      timeZone: "US/Eastern",
      timeZoneFallback: false,
      selectedDate: "1582-10-10",
    });
    expect(ranges(week, "1582-10-10")).toEqual([
      ["1582-10-10T04:56:02.000Z", "1582-10-11T04:56:02.000Z"],
    ]);
  });

  it("covers accepted instants that display in local years zero and 10000", async () => {
    const early = await resolveCalendarWeek("0000-12-31", databaseNow, "America/New_York");
    expect(early).toMatchObject({
      startDate: "0000-12-25",
      endDate: "0000-12-31",
      previousDate: null,
      nextDate: "0001-01-07",
    });
    expect(ranges(early, "0000-12-31")).toEqual([
      ["0000-12-31T04:56:02.000Z", "0001-01-01T04:56:02.000Z"],
    ]);

    const late = await resolveCalendarWeek("+010000-01-01", databaseNow, "Asia/Kathmandu");
    expect(late).toMatchObject({
      startDate: "9999-12-27",
      endDate: "+010000-01-02",
      previousDate: "9999-12-25",
      nextDate: null,
    });
    expect(ranges(late, "+010000-01-01")).toEqual([
      ["9999-12-31T18:15:00.000Z", "+010000-01-01T18:15:00.000Z"],
    ]);
  });

  it("clamps adjacent selections at the supported edges without changing the displayed week", async () => {
    const early = await resolveCalendarWeek("0001-01-01", databaseNow, "UTC");
    expect(early.previousDate).toBe("0000-12-31");
    const late = await resolveCalendarWeek("9999-12-26", databaseNow, "UTC");
    expect(late.nextDate).toBe("+010000-01-01");
  });
});
