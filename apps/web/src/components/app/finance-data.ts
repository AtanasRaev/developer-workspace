import { FinanceHistoryQuery, type FinanceHistory, type WorkspaceInvoices } from "@devws/contracts";
import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";
import type { Params } from "./work-history/query";

const query = FinanceHistoryQuery.omit({ interval: true })
  .extend({
    month: z.string().regex(/^\d{4}-\d{2}$/),
    period: z.literal("today"),
  })
  .partial();

export function financePeriod(input: Params, today: Temporal.PlainDate) {
  const parsed = query.safeParse(
    Object.fromEntries(Object.entries(input).filter(([, v]) => v !== "")),
  );
  if (!parsed.success) return null;
  const { month, period, from, to, ...filters } = parsed.data;
  if (!!from !== !!to || (month && (period || from)) || (period && from)) return null;
  const first =
    from ?? (period ? today.toString() : (month ?? today.toString().slice(0, 7)) + "-01");
  if (!FinanceHistoryQuery.shape.from.safeParse(first).success) return null;
  const start = Temporal.PlainDate.from(first);
  const end = to
    ? Temporal.PlainDate.from(to)
    : period
      ? start
      : start.with({ day: start.daysInMonth });
  const days = start.until(end).days + 1;
  if (days < 1 || days > 366) return null;
  const interval: FinanceHistoryQuery["interval"] =
    days <= 31 ? "day" : days <= 92 ? "week" : "month";
  const dates = { from: first, to: end.toString() };
  const anchor = start.toPlainYearMonth();
  return {
    dates,
    interval,
    filters,
    selection: from || period ? dates : { month: anchor.toString() },
    previous: anchor.subtract({ months: 1 }).toString(),
    next: anchor.add({ months: 1 }).toString(),
  };
}

export type Period = NonNullable<ReturnType<typeof financePeriod>>;

export const seriesKeys = ["estimated", "invoiced", "received"] as const;
export function chartBars(periods: FinanceHistory["series"][number]["periods"]) {
  // Only the SVG coordinates need a numeric scale. Keep the original text for every value.
  const values = periods.flatMap((p) => seriesKeys.map((key) => Number(p[key])));
  const high = Math.max(0, ...values),
    low = Math.min(0, ...values);
  const scale = 144 / (high - low || 1);
  const baseline = 8 + high * scale;
  return {
    baseline,
    bars: values.map((v, i) => {
      const height = v === 0 ? 0 : Math.max(3, Math.abs(v) * scale);
      return {
        x: Math.floor(i / 3) * 40 + 4 + (i % 3) * 11,
        y: v > 0 ? baseline - height : baseline,
        height,
      };
    }),
  };
}

export function longestFirst(
  a: { pricedBillableSeconds: number },
  b: { pricedBillableSeconds: number },
) {
  return b.pricedBillableSeconds - a.pricedBillableSeconds;
}

export function firstDue<T extends Pick<WorkspaceInvoices["items"][number], "dueDate" | "id">>(
  items: T[],
) {
  return [...new Map(items.map((item) => [item.id, item])).values()]
    .sort(
      (a, b) =>
        Number(!a.dueDate) - Number(!b.dueDate) ||
        (a.dueDate ?? "").localeCompare(b.dueDate ?? "") ||
        a.id.localeCompare(b.id),
    )
    .slice(0, 5);
}
