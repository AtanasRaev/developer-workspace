import { Temporal } from "@js-temporal/polyfill";

export function shortDuration(
  seconds: number,
  mode: "short" | "exact" | "axis" | "timer" = "short",
) {
  if (mode === "timer") {
    return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
  }
  if (mode === "axis" && seconds % 3600 === 0) return seconds / 3600 + "h";
  if (seconds === 0) return "0m";
  if (seconds < 60 && mode === "short") return "<1m";
  const minutes = Math.floor(seconds / 60);
  const parts: string[] = [];
  if (minutes >= 60) {
    parts.push(Math.floor(minutes / 60) + "h", String(minutes % 60).padStart(2, "0") + "m");
  } else if (minutes) parts.push(minutes + "m");
  const remainder = Math.floor(seconds) % 60;
  if (mode !== "short" && remainder) parts.push(remainder + "s");
  return parts.join(" ") || "<1s";
}

export function money(
  amount: string,
  currency: string,
  mode: "received" | "figure" | "exact" = "received",
) {
  if (mode === "exact") return amount + " " + currency;
  const figure = mode === "figure" || !/\.\d*[1-9]/.test(amount);
  const format = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    ...(figure ? { maximumFractionDigits: 0, minimumFractionDigits: 0 } : {}),
  });
  // Intl accepts decimal strings. Do not lose precision in a conversion to Number.
  return (format.format as (value: number | string) => string)(amount);
}

export function weekLabel(weekday: number) {
  return ["Mon", "Mon–Tue", "Mon–Wed", "Mon–Thu", "Mon–Fri", "Mon–Sat", "Mon–Sun"][weekday - 1];
}

export function monthLabel(value: string, short = false) {
  return Temporal.PlainDate.from(value.slice(0, 7) + "-01").toLocaleString("en-US", {
    month: short ? "short" : "long",
    year: short ? undefined : "numeric",
  });
}

export function shortDay(date: string, today: string, full = false) {
  if (full) return Temporal.PlainDate.from(date).toLocaleString("en-US", { dateStyle: "full" });
  return Temporal.PlainDate.from(date).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: date.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric",
  });
}

export function shortTime(
  instant: string | number,
  zone: string,
  mode: "minute" | "second" | "offset" | "millisecond" | "minuteOffset" = "minute",
) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    second: mode === "minute" || mode === "minuteOffset" ? undefined : "2-digit",
    fractionalSecondDigits: mode === "millisecond" ? 3 : undefined,
    timeZoneName: mode === "offset" || mode === "minuteOffset" ? "shortOffset" : undefined,
  }).format(new Date(instant));
}

// Use the interval day for both endpoints, including the next midnight.
export function overviewTime(
  instant: string | number,
  zone: string,
  precision: "minute" | "second" = "minute",
  hours?: number,
) {
  const length =
    hours ??
    Temporal.Instant.fromEpochMilliseconds(+new Date(instant)).toZonedDateTimeISO(zone).hoursInDay;
  const offset = length > 24;
  if (precision === "minute") return shortTime(instant, zone, offset ? "minuteOffset" : "minute");
  return shortTime(
    instant,
    zone,
    offset || (hours !== undefined && hours < 24) ? "offset" : "second",
  );
}

export function observationTime(
  instant: string,
  now: string,
  zone: string,
  precision: "second" | "millisecond" = "millisecond",
) {
  const local = Temporal.Instant.from(instant).toZonedDateTimeISO(zone);
  const today = Temporal.Instant.from(now).toZonedDateTimeISO(zone).toPlainDate().toString();
  return (
    shortDay(local.toPlainDate().toString(), today) +
    " · " +
    (precision === "second"
      ? overviewTime(instant, zone, precision)
      : shortTime(instant, zone, precision)) +
    " " +
    zone +
    (precision === "second" ? "" : " (" + local.offset + ")")
  );
}

export function relativeDay(date: string, today: string) {
  if (date === today) return "Today";
  if (Temporal.PlainDate.from(today).subtract({ days: 1 }).toString() === date) return "Yesterday";
  return shortDay(date, today);
}

export function lastSeen(
  instant: string,
  now: string,
  zone: string,
  absolute: (instant: string, zone: string) => string = shortTime,
) {
  const current = Temporal.Instant.from(now).toZonedDateTimeISO(zone);
  const observed = Temporal.Instant.from(instant).toZonedDateTimeISO(zone);
  const date = observed.toPlainDate().toString();
  const today = current.toPlainDate().toString();
  if (date !== today) return relativeDay(date, today);
  const minutes = Math.floor((current.epochMilliseconds - observed.epochMilliseconds) / 60000);
  if (minutes < 0 || minutes >= 60) return absolute(instant, zone);
  return minutes === 0 ? "just now" : minutes + "m ago";
}

export function projectShare(seconds: number, total: number) {
  const rounded = (Math.round((1000 * seconds) / total) / 10).toFixed(1);
  if (rounded === "0.0" && seconds > 0) return "<0.1%";
  if (rounded === "100.0" && seconds < total) return ">99.9%";
  return rounded + "%";
}
