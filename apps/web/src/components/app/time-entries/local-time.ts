import type { TimerSnapshot } from "@devws/contracts";
import { TimeEntryInstant } from "@devws/contracts/time-entry-values";
import { Temporal } from "@js-temporal/polyfill";

const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}[ T](?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/;

interface TimeChoice {
  instant: string;
  offset: string;
}

type LocalTimeResult =
  { kind: "invalid" | "gap" | "unsupported-zone" } | { kind: "valid"; choices: TimeChoice[] };

export interface LocalTimeFieldValue {
  value: string;
  selectedInstant: string;
  result: LocalTimeResult;
}

export function resolveLocalTime(value: string, timeZone: string): LocalTimeResult {
  if (!LOCAL_TIME.test(value)) return { kind: "invalid" };
  if (!isSupportedTimeZone(timeZone)) return { kind: "unsupported-zone" };

  try {
    const local = Temporal.PlainDateTime.from(value);
    const choices: TimeChoice[] = [];
    const disambiguations = ["earlier", "later"] as const;
    for (const disambiguation of disambiguations) {
      const zoned = local.toZonedDateTime(timeZone, { disambiguation });
      // When the clock jumps forward, disambiguation shifts the requested time.
      if (!zoned.toPlainDateTime().equals(local)) continue;

      const instant = zoned.toInstant().toString({ smallestUnit: "second" });
      if (!choices.some((choice) => choice.instant === instant)) {
        choices.push({ instant, offset: zoned.offset });
      }
    }
    return choices.length === 0 ? { kind: "gap" } : { kind: "valid", choices };
  } catch (error) {
    if (error instanceof RangeError) return { kind: "invalid" };
    throw error;
  }
}

export function toLocalTime(instant: string, timeZone: string) {
  const zoned = Temporal.Instant.from(instant).toZonedDateTimeISO(timeZone);
  return {
    value: zoned.toPlainDateTime().toString({ smallestUnit: "second" }).replace("T", " "),
    offset: zoned.offset,
  };
}

export function timeFieldFromInstant(instant: string, timeZone: string): LocalTimeFieldValue {
  const { value } = toLocalTime(instant, timeZone);
  return { value, selectedInstant: instant, result: resolveLocalTime(value, timeZone) };
}

export function isSupportedTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone });
    return true;
  } catch (error) {
    if (error instanceof RangeError) return false;
    throw error;
  }
}

export function selectTimeInstant(result: LocalTimeResult, selectedInstant: string) {
  if (result.kind !== "valid") return undefined;
  const choice =
    result.choices.length === 1
      ? result.choices[0]
      : result.choices.find(({ instant }) => instant === selectedInstant);
  return TimeEntryInstant.safeParse(choice?.instant).data;
}

export function formatDuration(seconds: number): string {
  const units = [
    [Math.floor(seconds / 3600), "h"],
    [Math.floor((seconds % 3600) / 60), "min"],
    [seconds % 60, "s"],
  ] as const;
  return units
    .filter(([amount]) => amount > 0)
    .map(([amount, unit]) => `${amount} ${unit}`)
    .join(" ");
}

export function timerElapsedSeconds(
  {
    runningSince,
    recordedSeconds,
    serverNow,
  }: Pick<TimerSnapshot, "runningSince" | "recordedSeconds" | "serverNow">,
  elapsedMs: number,
): number {
  if (runningSince === null) return recordedSeconds;
  const runningMs = Math.max(0, Date.parse(serverNow) - Date.parse(runningSince) + elapsedMs);
  return recordedSeconds + Math.floor(runningMs / 1000);
}
