import { Temporal } from "@js-temporal/polyfill";

export function localCalendar(now: Date, zone: string | null) {
  const instant = Temporal.Instant.fromEpochMilliseconds(now.getTime());
  try {
    return { local: instant.toZonedDateTimeISO(zone ?? "UTC"), timeZoneFallback: false };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return { local: instant.toZonedDateTimeISO("UTC"), timeZoneFallback: true };
  }
}

// Without a time, Temporal selects the first instant even if midnight is missing.
export function firstInstant(day: Temporal.PlainDate, timeZone: string) {
  return new Date(day.toZonedDateTime(timeZone).epochMilliseconds);
}

export function dayBounds(date: string, timeZone: string) {
  const local = Temporal.PlainDate.from(date);
  return {
    start: firstInstant(local, timeZone),
    end: firstInstant(local.add({ days: 1 }), timeZone),
    timeZone,
  };
}
