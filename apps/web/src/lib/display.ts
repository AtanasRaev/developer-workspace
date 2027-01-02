import { Temporal } from "@js-temporal/polyfill";

export function shortDuration(seconds: number) {
  if (seconds === 0) return "0m";
  if (seconds < 60) return "<1m";
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? minutes + "m"
    : Math.floor(minutes / 60) + "h " + String(minutes % 60).padStart(2, "0") + "m";
}

export function money(amount: string, currency: string, figure = false) {
  const format = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    ...(figure ? { maximumFractionDigits: 0, minimumFractionDigits: 0 } : {}),
  });
  // Intl accepts decimal strings. Do not lose precision in a conversion to Number.
  return (format.format as (value: number | string) => string)(amount);
}

export function shortDay(date: string, today: string) {
  return Temporal.PlainDate.from(date).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: date.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric",
  });
}

export function shortTime(instant: string, zone: string) {
  return Temporal.Instant.from(instant)
    .toZonedDateTimeISO(zone)
    .toPlainTime()
    .toString({ smallestUnit: "minute" });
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
  return minutes === 0 ? "Just now" : minutes + "m ago";
}
