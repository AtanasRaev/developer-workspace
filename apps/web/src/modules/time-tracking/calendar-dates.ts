import "server-only";
import { setImmediate } from "node:timers/promises";
import { MAX_TIME_SUMMARY_DATE, MIN_TIME_SUMMARY_DATE } from "@devws/contracts";
import { Temporal } from "@js-temporal/polyfill";

const SECOND_MS = 1_000;
const DAY_MS = 86_400 * SECOND_MS;
const BATCH_MS = 8_000 * SECOND_MS;
const WEEK_DAYS = 7;
const minimumDate = Temporal.PlainDate.from(MIN_TIME_SUMMARY_DATE);
const maximumDate = Temporal.PlainDate.from(MAX_TIME_SUMMARY_DATE);

// Include the era. Years 0000 and 0001 are both year 1 in an era-based format.
const dateFormat = {
  calendar: "gregory",
  numberingSystem: "latn",
  era: "short",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
} as const;
const utcDateFormat = new Intl.DateTimeFormat("en", { ...dateFormat, timeZone: "UTC" });

interface CalendarSpan {
  start: Date;
  end: Date;
}

interface CalendarDay {
  date: string;
  ranges: CalendarSpan[];
}

function calendarFormat(timeZone: string) {
  try {
    return {
      timeZone,
      timeZoneFallback: false,
      formatter: new Intl.DateTimeFormat("en", { ...dateFormat, timeZone }),
    };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return { timeZone: "UTC", timeZoneFallback: true, formatter: utcDateFormat };
  }
}

/** An explicit UTC offset is constant, including across historical dates. */
function fixedOffsetMs(timeZone: string): number | undefined {
  if (timeZone === "UTC") return 0;
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(timeZone);
  if (!match) return undefined;
  const [, sign, hours, minutes] = match;
  return (sign === "-" ? -1 : 1) * (Number(hours) * 60 + Number(minutes)) * 60 * SECOND_MS;
}

function span(start: number, end: number): CalendarSpan {
  return { start: new Date(start), end: new Date(end) };
}

async function findNamedZoneSpans(
  days: CalendarDay[],
  nominalMidnights: number[],
  firstMidnight: number,
  formatDate: Intl.DateTimeFormat["format"],
): Promise<void> {
  const dayIndices = new Map(
    nominalMidnights.map((midnight, index) => [utcDateFormat.format(midnight), index]),
  );
  // An offset is shorter than one day. Thus these nine UTC days contain every instant in the
  // local week. Entries and IANA transitions use whole seconds. Test each second against the
  // runtime's actual local date to avoid assumptions about when or how often clocks changed.
  const firstProbe = firstMidnight - DAY_MS;
  const afterLastProbe = firstMidnight + (WEEK_DAYS + 1) * DAY_MS;
  let spanStart = firstProbe;
  let activeDay: number | undefined;

  for (let batchStart = firstProbe; batchStart < afterLastProbe; batchStart += BATCH_MS) {
    const batchEnd = Math.min(batchStart + BATCH_MS, afterLastProbe);
    for (let instant = batchStart; instant < batchEnd; instant += SECOND_MS) {
      const observedDay = dayIndices.get(formatDate(instant));
      if (observedDay === activeDay) continue;
      if (activeDay !== undefined) days[activeDay]!.ranges.push(span(spanStart, instant));
      spanStart = instant;
      activeDay = observedDay;
    }
    // Let other requests run between short batches of ICU calls.
    if (batchEnd < afterLastProbe) await setImmediate();
  }

  if (activeDay !== undefined) days[activeDay]!.ranges.push(span(spanStart, afterLastProbe));
}

/** Resolve the week of a date that passed the summary query contract, or the database's today. */
export async function resolveCalendarWeek(
  requestedDate: string | undefined,
  databaseNow: Date,
  savedTimeZone: string,
) {
  const { timeZone, timeZoneFallback, formatter } = calendarFormat(savedTimeZone);
  const today = Temporal.Instant.fromEpochMilliseconds(databaseNow.getTime())
    .toZonedDateTimeISO(timeZone)
    .toPlainDate();
  const selected = requestedDate === undefined ? today : Temporal.PlainDate.from(requestedDate);
  const monday = selected.subtract({ days: selected.dayOfWeek - 1 });
  const sunday = monday.add({ days: WEEK_DAYS - 1 });
  const firstMidnight = Date.parse(`${monday}T00:00:00Z`);
  const days: CalendarDay[] = Array.from({ length: WEEK_DAYS }, (_, index) => ({
    date: monday.add({ days: index }).toString(),
    ranges: [],
  }));
  const nominalMidnights = days.map((_, index) => firstMidnight + index * DAY_MS);
  const offset = fixedOffsetMs(formatter.resolvedOptions().timeZone);
  if (offset === undefined) {
    await findNamedZoneSpans(days, nominalMidnights, firstMidnight, formatter.format);
  } else {
    for (const [index, midnight] of nominalMidnights.entries()) {
      days[index]!.ranges.push(span(midnight - offset, midnight - offset + DAY_MS));
    }
  }

  const previous = selected.subtract({ days: WEEK_DAYS });
  const next = selected.add({ days: WEEK_DAYS });
  return {
    timeZone,
    timeZoneFallback,
    today: today.toString(),
    selectedDate: selected.toString(),
    startDate: monday.toString(),
    endDate: sunday.toString(),
    previousDate:
      Temporal.PlainDate.compare(monday, minimumDate) > 0
        ? (Temporal.PlainDate.compare(previous, minimumDate) < 0
            ? minimumDate
            : previous
          ).toString()
        : null,
    nextDate:
      Temporal.PlainDate.compare(sunday, maximumDate) < 0
        ? (Temporal.PlainDate.compare(next, maximumDate) > 0 ? maximumDate : next).toString()
        : null,
    days,
  };
}
