import { Temporal } from "@js-temporal/polyfill";
import { expect, it } from "vitest";
import {
  chartBars,
  financePeriod,
  reportPeriod,
  trackedParts,
  firstDue,
  longestFirst,
} from "@/components/app/finance-data";

const today = Temporal.PlainDate.from("2024-02-29");
it.each([
  [1, "day"],
  [31, "day"],
  [32, "week"],
  [92, "week"],
  [93, "month"],
  [366, "month"],
] as const)("groups %i inclusive days by %s", (days, interval) => {
  const dates = { from: today.toString(), to: today.add({ days: days - 1 }).toString() };
  expect(financePeriod(dates, today)).toMatchObject({ dates, interval });
});
it("anchors months and today to the account date and ignores empty fields", () => {
  expect(
    financePeriod({ month: "", clientId: "", projectId: "", currency: "" }, today),
  ).toMatchObject({
    dates: { from: "2024-02-01", to: "2024-02-29" },
    filters: {},
    previous: "2024-01",
    next: "2024-03",
  });
  expect(financePeriod({ period: "today" }, today)?.dates).toEqual({
    from: "2024-02-29",
    to: "2024-02-29",
  });
  expect(financePeriod({ month: "2025-01" }, today)?.previous).toBe("2024-12");
});
it("rejects ambiguous, invalid, incomplete and out-of-range inputs", () => {
  for (const input of [
    { month: "2025-13" },
    { month: "0000-01" },
    { month: "2025-01", period: "today" },
    { from: "2025-01-01" },
    { to: "2025-01-01" },
    { from: "2025-02-29", to: "2025-03-01" },
    { from: "2024-01-01", to: "2025-01-01" },
    { from: "2025-01-02", to: "2025-01-01" },
    { currency: ["EUR", "JPY"] },
    { clientId: "x" },
    { interval: "day" },
  ]) {
    expect(financePeriod(input, today)).toBeNull();
  }
});
it("keeps all three positions and makes small amounts visible on either side of zero", () => {
  const { baseline, bars } = chartBars([
    { estimated: "999999999999999.00", invoiced: "0.01", received: "-0.01" },
    { estimated: "0", invoiced: "0", received: "0" },
  ]);
  expect(bars.map((b) => b.x)).toEqual([4, 15, 26, 44, 55, 66]);
  expect(bars.map((b) => b.height)).toEqual([144, 3, 3, 0, 0, 0]);
  expect(bars[1]!.y + 3).toBe(baseline);
  expect(bars[2]!.y).toBe(baseline);
  expect(baseline + 3).toBeLessThan(160);
  expect(chartBars([{ estimated: "0", invoiced: "0", received: "-12" }]).bars[2]).toMatchObject({
    y: 8,
    height: 144,
  });
});
it("sorts by priced time and merges the first five due invoices with undated invoices last", () => {
  const time = [25, 5, 50].map((pricedBillableSeconds) => ({ pricedBillableSeconds }));
  expect(time.sort(longestFirst).map((t) => t.pricedBillableSeconds)).toEqual([50, 25, 5]);
  const items = [null, "2025-03-02", "2025-03-01", "2025-03-02", null, "2025-03-03"].map(
    (dueDate, i) => ({ dueDate, id: String(i) }),
  );
  expect(firstDue([...items.reverse(), items[0]!]).map((i) => i.id)).toEqual([
    "2",
    "1",
    "3",
    "5",
    "0",
  ]);
});

it("keeps the exact scale limits when adjacent amounts have the same floating-point value", () => {
  expect(
    chartBars([
      { estimated: "999999999999999.98", invoiced: "100.00", received: "-999999999999999.98" },
      { estimated: "0.00", invoiced: "999999999999999.99", received: "-999999999999999.99" },
    ]),
  ).toMatchObject({ top: "999999999999999.99", bottom: "-999999999999999.99" });
});

it("accepts only report dates and rejects an empty range or filter", () => {
  expect(reportPeriod({ start: "2024-02-01", end: "2024-02-29" }, today)?.dates).toEqual({
    from: "2024-02-01",
    to: "2024-02-29",
  });
  for (const input of [
    { start: "", end: "" },
    { month: "" },
    { period: "" },
    { currency: "EUR" },
    { from: "2024-02-01", to: "2024-02-29" },
  ])
    expect(reportPeriod(input, today)).toBeNull();
});
it("omits a bar if no time was tracked or the parts exceed the total by even one second", () => {
  const project = { trackedSeconds: 0, unratedBillableSeconds: 0, currencies: [] };
  expect(trackedParts(project)).toBeNull();
  expect(trackedParts({ ...project, trackedSeconds: 5, unratedBillableSeconds: 6 })).toBeNull();
  expect(trackedParts({ ...project, trackedSeconds: 5, unratedBillableSeconds: 4 })).toEqual({
    priced: 0,
    unrated: 4,
    nonbillable: 1,
  });
});
