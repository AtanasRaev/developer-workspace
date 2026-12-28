import { Temporal } from "@js-temporal/polyfill";
import { ApiError } from "./api/errors";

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
function firstInstant(day: Temporal.PlainDate, timeZone: string) {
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

/** Both dates have passed the query schema. The end instant is exclusive. */
export function calendarRange(
  now: Date,
  zone: string | null,
  query: { from?: string; to?: string },
) {
  const { local, timeZoneFallback } = localCalendar(now, zone);
  const timeZone = local.timeZoneId;
  const last = query.to ? Temporal.PlainDate.from(query.to) : local.toPlainDate();
  const first = query.from ? Temporal.PlainDate.from(query.from) : last.subtract({ days: 29 });
  const distance = first.until(last).days;
  if (distance < 0 || distance >= 366) throw new ApiError("VALIDATION_ERROR");
  return {
    timeZone,
    timeZoneFallback,
    from: first.toString(),
    to: last.toString(),
    start: firstInstant(first, timeZone),
    end: firstInstant(last.add({ days: 1 }), timeZone),
  };
}
