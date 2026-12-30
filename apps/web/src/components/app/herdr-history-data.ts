import type { HerdrHistory, HistoryLane } from "@devws/contracts/herdr-history";
import { Temporal } from "@js-temporal/polyfill";
import { dayBounds, localCalendar } from "@/lib/calendar-range";
import { formatHerdrDuration } from "./herdr-format";
import { durations } from "./history-labels";
export { durations } from "./history-labels";

export function incompleteFigures(
  missing: HerdrHistory["incomplete"],
  deviceLimit: boolean,
  date?: string,
) {
  return deviceLimit || missing.some((day) => date === undefined || day.date === date);
}

export function formatFigure(
  totals: HerdrHistory["totals"],
  key: keyof HerdrHistory["totals"],
  incomplete: boolean,
) {
  const value = totals[key];
  if (incomplete && value === 0) return "Unknown";
  return key.endsWith("Ms") ? formatHerdrDuration(value) : String(value);
}

export function barParts(totals: HerdrHistory["totals"]) {
  const values = durations.map(([state]) => totals[`${state}Ms`]);
  const sum = values.reduce((a, b) => a + b, 0);
  let start = 0;
  return values.map((value) => {
    const width = sum ? (value * 100) / sum : 0;
    const part = { x: start, width };
    start += width;
    return part;
  });
}

export function navigation({
  from,
  to,
  asOf,
  timeZone,
}: Pick<HerdrHistory, "from" | "to" | "asOf" | "timeZone">) {
  const today = localCalendar(new Date(asOf), timeZone).local.toPlainDate();
  const earliest = today.subtract({ months: 13 }).toString();
  return {
    today: today.toString(),
    earliest,
    previous:
      from > earliest ? Temporal.PlainDate.from(from).subtract({ days: 1 }).toString() : null,
    next: to < today.toString() ? Temporal.PlainDate.from(to).add({ days: 1 }).toString() : null,
  };
}

export function axis(date: string, zone: string, lanes: HistoryLane[]) {
  const bounds = dayBounds(date, zone);
  let start = +bounds.start,
    end = +bounds.end;
  // A saved range can belong to a different zone. Include every instant.
  for (const { intervals, marks } of lanes) {
    for (const interval of intervals) {
      start = Math.min(start, Date.parse(interval.start));
      end = Math.max(end, Date.parse(interval.end));
    }
    for (const { time } of marks) {
      start = Math.min(start, Date.parse(time));
      end = Math.max(end, Date.parse(time));
    }
  }
  return {
    start,
    end,
    dayMs: +bounds.end - +bounds.start,
    extended: start !== +bounds.start || end !== +bounds.end,
    position: (time: string) =>
      (((Date.parse(time) - start) * 10000) / (end - start || 1)).toFixed(3),
  };
}

export function strip(lane: HistoryLane, position: ReturnType<typeof axis>["position"]) {
  const paths = {
    working: "",
    waiting: "",
    idle: "",
    done: "",
    noData: "",
    finished: "",
    attention: "",
  };
  let working = 0;
  for (const { start, end, state } of lane.intervals) {
    if (state === "working") working += Date.parse(end) - Date.parse(start);
    paths[state] += `M${position(start)} 6H${position(end)}V18H${position(start)}Z`;
  }
  for (const { time, kind } of lane.marks)
    paths[kind] += `M${position(time)} ${kind === "finished" ? 0 : 14}v10`;
  return { paths, working };
}
