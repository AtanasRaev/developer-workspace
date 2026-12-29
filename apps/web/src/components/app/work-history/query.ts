import { Temporal } from "@js-temporal/polyfill";
import type { SearchWorkHistoryInput, WorkHistory } from "@devws/contracts";
import { isId } from "../directory-read";

export const periods = {
  last30: "Last 30 days",
  today: "Today",
  week: "This week",
  month: "This month",
};
export const billing = {
  billable: "Billable",
  nonbillable: "Non-billable",
  missing: "Missing rate",
};
export type Range = { from: string; to: string; period?: keyof typeof periods | "calendar" };
export type Controls = Range & {
  projectId?: string;
  taskId?: string;
  billing?: keyof typeof billing;
};
export type Params = Record<string, string | string[] | undefined>;

export function preset(period: keyof typeof periods, today: string): Range {
  const date = Temporal.PlainDate.from(today);
  let from = date,
    to = date;
  if (period === "last30") from = date.subtract({ days: 29 });
  if (period === "week") {
    from = date.subtract({ days: date.dayOfWeek - 1 });
    to = from.add({ days: 6 });
  }
  if (period === "month") {
    from = date.with({ day: 1 });
    to = date.with({ day: date.daysInMonth });
  }
  return { period, from: from.toString(), to: to.toString() };
}

export function validRange(from: string, to: string) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(from) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(to) ||
    from < "0001-01-01" ||
    from > to
  )
    return false;
  try {
    return Temporal.PlainDate.from(from).until(to).days < 366;
  } catch {
    return false;
  }
}

export function step(range: Range, direction: number): Range | undefined {
  let start = Temporal.PlainDate.from(range.from),
    end = Temporal.PlainDate.from(range.to);
  const month = range.period === "month" || range.period === "calendar";
  if (month) {
    start = start.add({ months: direction });
    end = start.with({ day: start.daysInMonth });
  } else {
    const days = (start.until(end).days + 1) * direction;
    start = start.add({ days });
    end = end.add({ days });
  }
  const from = start.toString(),
    to = end.toString();
  if (validRange(from, to)) return { from, to, period: month ? "calendar" : undefined };
}

function choice<T extends object>(options: T, value: unknown) {
  return Object.keys(options).find((key) => key === value) as keyof T | undefined;
}
export function parse(params: Params, today: string, owner: boolean): Controls {
  const { from, to, period, projectId, taskId } = params;
  let range = preset(choice(periods, period) ?? "last30", today);
  if (typeof from === "string" && typeof to === "string" && validRange(from, to)) {
    range = { from, to };
    if (period === "calendar" && from.endsWith("-01") && preset("month", from).to === to)
      range.period = "calendar";
  }
  return {
    ...range,
    projectId: isId(projectId) ? projectId.toLowerCase() : undefined,
    taskId: isId(taskId) ? taskId.toLowerCase() : undefined,
    ...(owner ? { billing: choice(billing, params.billing) } : {}),
  };
}
export function address(path: string, c: Controls) {
  const params = new URLSearchParams();
  if (c.period) params.set("period", c.period);
  if (!c.period || c.period === "calendar") {
    params.set("from", c.from);
    params.set("to", c.to);
  }
  for (const key of ["projectId", "taskId", "billing"] as const)
    if (c[key]) params.set(key, c[key]);
  return path + "?" + params;
}
export function query(
  { from, to, projectId, taskId, billing }: Controls,
  text = "",
  cursor?: string,
): SearchWorkHistoryInput {
  return {
    from,
    to,
    projectId,
    taskId,
    q: text.trim() || undefined,
    ...(billing === "missing"
      ? { missingRate: true }
      : billing
        ? { billable: billing === "billable" }
        : {}),
    cursor,
  };
}
export function rowKey(item: WorkHistory["items"][number]) {
  return item.kind + "/" + item.id;
}
export class HistoryChanged extends Error {}

function samePeriod(a: WorkHistory, b: WorkHistory) {
  return (
    a.from === b.from &&
    a.to === b.to &&
    a.timeZone === b.timeZone &&
    a.timeZoneFallback === b.timeZoneFallback
  );
}

export function sameTotals(previous: WorkHistory, first: WorkHistory) {
  const a = previous.totals!,
    b = first.totals!;
  return (
    samePeriod(previous, first) &&
    a.rows === b.rows &&
    a.inRangeSeconds === b.inRangeSeconds &&
    a.hasMissingRate === b.hasMissingRate &&
    a.amounts?.length === b.amounts?.length &&
    (a.amounts ?? []).every(({ currency, amount }) =>
      b.amounts?.some((item) => item.currency === currency && item.amount === amount),
    )
  );
}

export function append(previous: WorkHistory, next: WorkHistory): WorkHistory {
  if (!samePeriod(previous, next)) throw new HistoryChanged("Period changed");
  const items = new Map(previous.items.map((item) => [rowKey(item), item]));
  for (const item of next.items) items.set(rowKey(item), item);
  return { ...previous, items: [...items.values()], nextCursor: next.nextCursor };
}

// A transfer can change the role between the frame and the history read.
export function matchesRole(data: WorkHistory, owner: boolean) {
  return (
    (!data.totals || owner === (data.totals.amounts !== undefined)) &&
    data.items.every((item) => owner === (item.billable !== undefined))
  );
}
