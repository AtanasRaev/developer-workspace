import { Temporal } from "@js-temporal/polyfill";

export function toLocalTime(instant: string, timeZone: string) {
  const zoned = Temporal.Instant.from(instant).toZonedDateTimeISO(timeZone);
  return {
    value: zoned.toPlainDateTime().toString({ smallestUnit: "second" }).replace("T", " "),
    offset: zoned.offset,
  };
}
