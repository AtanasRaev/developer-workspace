import { describe, expect, it } from "vitest";
import { resolveCalendarMonth, resolveCalendarWeek } from "@/modules/time-tracking/calendar-dates";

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

describe("calendar months", () => {
  it("uses the saved numeric offset to select the month at the exact rollover", async () => {
    const before = await resolveCalendarMonth(new Date("2024-02-29T18:14:59.999Z"), "+0545");
    const after = await resolveCalendarMonth(new Date("2024-02-29T18:15:00Z"), "+0545");

    expect(before).toEqual({
      timeZone: "+0545",
      timeZoneFallback: false,
      startDate: "2024-02-01",
      ranges: [{ start: new Date("2024-01-31T18:15:00Z"), end: new Date("2024-02-29T18:15:00Z") }],
    });
    expect(after).toEqual({
      timeZone: "+0545",
      timeZoneFallback: false,
      startDate: "2024-03-01",
      ranges: [{ start: new Date("2024-02-29T18:15:00Z"), end: new Date("2024-03-31T18:15:00Z") }],
    });
  });

  it("uses UTC with a fallback label when the saved zone is unavailable", async () => {
    expect(await resolveCalendarMonth(databaseNow, "Asia/Unavailable")).toEqual({
      timeZone: "UTC",
      timeZoneFallback: true,
      startDate: "2026-03-01",
      ranges: [{ start: new Date("2026-03-01T00:00:00Z"), end: new Date("2026-04-01T00:00:00Z") }],
    });
  });

  it.each([
    ["2024-03-01", "2024-02-29T22:00:00Z", "2024-03-31T21:00:00Z"],
    ["2024-10-01", "2024-09-30T21:00:00Z", "2024-10-31T22:00:00Z"],
  ])(
    "includes actual elapsed time through Sofia's offset change in %s",
    async (startDate, start, end) => {
      const month = await resolveCalendarMonth(new Date(`${startDate}T12:00:00Z`), "Europe/Sofia");
      expect(month.startDate).toBe(startDate);
      expect(month.ranges).toEqual([{ start: new Date(start), end: new Date(end) }]);
    },
  );

  it("keeps disjoint month spans across Newfoundland's return to the previous month", async () => {
    const earlyNovember = await resolveCalendarMonth(
      new Date("2009-11-01T02:30:59.999Z"),
      "America/St_Johns",
    );
    expect(earlyNovember.startDate).toBe("2009-11-01");
    expect(earlyNovember.ranges).toEqual([
      { start: new Date("2009-11-01T02:30:00Z"), end: new Date("2009-11-01T02:31:00Z") },
      { start: new Date("2009-11-01T03:30:00Z"), end: new Date("2009-12-01T03:30:00Z") },
    ]);

    const lateOctober = await resolveCalendarMonth(
      new Date("2009-11-01T02:31:00Z"),
      "America/St_Johns",
    );
    expect(lateOctober.startDate).toBe("2009-10-01");
    expect(lateOctober.ranges).toEqual([
      { start: new Date("2009-10-01T02:30:00Z"), end: new Date("2009-11-01T02:30:00Z") },
      { start: new Date("2009-11-01T02:31:00Z"), end: new Date("2009-11-01T03:30:00Z") },
    ]);
  });

  it("shares the exact second at Manila's date skip with the next month", async () => {
    const december = await resolveCalendarMonth(new Date("1844-12-31T15:56:07Z"), "Asia/Manila");
    expect(december.startDate).toBe("1844-12-01");
    expect(december.ranges).toEqual([
      { start: new Date("1844-12-01T15:56:08Z"), end: new Date("1844-12-31T15:56:08Z") },
    ]);

    const january = await resolveCalendarMonth(new Date("1844-12-31T15:56:08Z"), "Asia/Manila");
    expect(january.startDate).toBe("1845-01-01");
    expect(january.ranges).toEqual([
      { start: new Date("1844-12-31T15:56:08Z"), end: new Date("1845-01-31T15:56:08Z") },
    ]);
  });

  it("resolves the UTC spans of months in local years zero and 10000", async () => {
    const early = await resolveCalendarMonth(new Date("0001-01-01T00:00:00Z"), "US/Eastern");
    expect(early.startDate).toBe("0000-12-01");
    expect(early.ranges).toEqual([
      { start: new Date("0000-12-01T04:56:02Z"), end: new Date("0001-01-01T04:56:02Z") },
    ]);

    const late = await resolveCalendarMonth(new Date("9999-12-31T18:15:00Z"), "Asia/Kathmandu");
    expect(late.startDate).toBe("+010000-01-01");
    expect(late.ranges).toEqual([
      { start: new Date("9999-12-31T18:15:00Z"), end: new Date("+010000-01-31T18:15:00Z") },
    ]);
  });
});
