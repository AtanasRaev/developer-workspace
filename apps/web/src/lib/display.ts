import { Temporal } from "@js-temporal/polyfill";

export { money, shortDuration } from "./display-values";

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
  mode: "minute" | "second" | "offset" | "millisecond" = "minute",
) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    second: mode === "minute" ? undefined : "2-digit",
    fractionalSecondDigits: mode === "millisecond" ? 3 : undefined,
    timeZoneName: mode === "offset" ? "shortOffset" : undefined,
  }).format(new Date(instant));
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
    shortTime(instant, zone, precision) +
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

export function lastSeen(instant: string, now: string, zone: string) {
  const current = Temporal.Instant.from(now).toZonedDateTimeISO(zone);
  const observed = Temporal.Instant.from(instant).toZonedDateTimeISO(zone);
  const date = observed.toPlainDate().toString();
  const today = current.toPlainDate().toString();
  if (date !== today) return relativeDay(date, today);
  const minutes = Math.floor((current.epochMilliseconds - observed.epochMilliseconds) / 60000);
  if (minutes < 0 || minutes >= 60) return shortTime(instant, zone);
  return minutes === 0 ? "just now" : minutes + "m ago";
}

export function projectShare(seconds: number, total: number) {
  const rounded = (Math.round((1000 * seconds) / total) / 10).toFixed(1);
  if (rounded === "0.0" && seconds > 0) return "<0.1%";
  if (rounded === "100.0" && seconds < total) return ">99.9%";
  return rounded + "%";
}
