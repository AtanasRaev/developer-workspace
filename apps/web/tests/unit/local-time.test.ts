import { describe, expect, it } from "vitest";
import { formatDuration, timerElapsedSeconds } from "@/components/app/time-entries/duration";
import {
  isSupportedTimeZone,
  resolveLocalTime,
  selectTimeInstant,
  timeFieldFromInstant,
  toLocalTime,
} from "@/components/app/time-entries/local-time";

describe("wall time resolution", () => {
  it.each([
    ["2024-01-06 00:01:09", "America/New_York", "2024-01-06T05:01:09Z", "-05:00"],
    ["2024-01-06T00:01", "Asia/Kathmandu", "2024-01-05T18:16:00Z", "+05:45"],
    ["1900-01-01 10:00:00", "Europe/Paris", "1900-01-01T09:50:39Z", "+00:09:21"],
  ])("resolves %s in %s without losing seconds", (local, zone, instant, offset) => {
    const result = resolveLocalTime(local, zone);
    expect(result).toEqual({ kind: "valid", choices: [{ instant, offset }] });
    expect(selectTimeInstant(result, "")).toBe(instant);
    expect(toLocalTime(instant, zone)).toEqual({
      value: local.replace("T", " ").padEnd(19, ":00"),
      offset,
    });
  });

  it.each([
    ["2024-03-31 03:15:17", "Europe/Sofia"],
    ["2024-10-06 02:15:11", "Australia/Lord_Howe"],
    ["2011-12-30 12:00:00", "Pacific/Apia"],
  ])("rejects the gap %s in %s", (local, zone) => {
    expect(resolveLocalTime(local, zone)).toEqual({ kind: "gap" });
  });

  it.each([
    [
      "2024-10-27 03:15:17",
      "Europe/Sofia",
      "2024-10-27T00:15:17Z",
      "+03:00",
      "2024-10-27T01:15:17Z",
      "+02:00",
    ],
    [
      "2024-04-07 01:45:11",
      "Australia/Lord_Howe",
      "2024-04-06T14:45:11Z",
      "+11:00",
      "2024-04-06T15:15:11Z",
      "+10:30",
    ],
  ])("requires a selection for %s in %s", (local, zone, early, oldOffset, late, newOffset) => {
    const result = resolveLocalTime(local, zone);
    expect(result).toEqual({
      kind: "valid",
      choices: [
        { instant: early, offset: oldOffset },
        { instant: late, offset: newOffset },
      ],
    });
    expect(selectTimeInstant(result, "")).toBeUndefined();
    expect(selectTimeInstant(result, "2024-01-01T00:00:00Z")).toBeUndefined();
    expect(selectTimeInstant(result, early)).toBe(early);
    expect(selectTimeInstant(result, late)).toBe(late);
    expect(toLocalTime(late, zone)).toEqual({ value: local, offset: newOffset });
  });

  it.each([
    "2024-02-30 14:15:17",
    "2024-04-01 24:00:00",
    "2016-12-31 23:59:60",
    "2024-10-27 03:15:17.1",
    "2024-10-27 03:15:17Z",
    "2024-10-27 03:15:17+03:00",
    "2024-10-27 03:15:17[Europe/Sofia]",
  ])("rejects invalid local input %s", (local) => {
    expect(resolveLocalTime(local, "Europe/Sofia")).toEqual({ kind: "invalid" });
  });

  it("keeps the first canonical UTC second available when its local year is zero", () => {
    const timeZone = "America/New_York";
    const instant = "0001-01-01T00:00:00Z";
    const local = toLocalTime(instant, timeZone);
    expect(local.value).toMatch(/^0000-/);
    expect(selectTimeInstant(resolveLocalTime(local.value, timeZone), "")).toBe(instant);
    expect(selectTimeInstant(resolveLocalTime(local.value, "UTC"), "")).toBeUndefined();
  });

  it("identifies unsupported stored time zones", () => {
    expect(isSupportedTimeZone("Europe/Sofia")).toBe(true);
    expect(isSupportedTimeZone("Europe/Nowhere")).toBe(false);
  });

  it("keeps the saved instant as the initial selection in a repeated local time", () => {
    const saved = "2024-10-27T01:15:17Z";
    const initial = timeFieldFromInstant(saved, "Europe/Sofia");
    expect(initial.value).toBe("2024-10-27 03:15:17");
    expect(initial.selectedInstant).toBe(saved);
    expect(selectTimeInstant(initial.result, initial.selectedInstant)).toBe(saved);
  });
});

it("keeps whole seconds in display durations", () => {
  expect(formatDuration(1)).toBe("1 s");
  expect(formatDuration(60)).toBe("1 min");
  expect(formatDuration(3671)).toBe("1 h 1 min 11 s");
});

it("keeps the open interval at zero until a reversed clock catches up", () => {
  const sample = {
    recordedSeconds: 30,
    serverNow: "2026-12-03T12:00:00.500Z",
    runningSince: "2026-12-03T12:00:10Z",
  };
  expect(timerElapsedSeconds(sample, 5000)).toBe(30);
  expect(timerElapsedSeconds(sample, 10_400)).toBe(30);
  expect(timerElapsedSeconds(sample, 10_500)).toBe(31);
});

it("does not add the browser tick while the timer is paused", () => {
  const sample = {
    recordedSeconds: 30,
    serverNow: "2026-12-03T12:00:00.500Z",
    runningSince: null,
  };
  expect(timerElapsedSeconds(sample, 3000)).toBe(30);
});
