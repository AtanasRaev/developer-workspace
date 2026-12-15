import { describe, expect, it } from "vitest";
import {
  emptyEarnings,
  formatMinorUnits,
  readEarningsTotals,
  roundEarnings,
} from "@/modules/finance/summary-totals";

describe("earnings rounding", () => {
  it("uses half-up rounding in each currency's minor unit", () => {
    expect(roundEarnings("179999", "USD")).toBe("0.00");
    expect(roundEarnings("180000", "USD")).toBe("0.01");
    expect(roundEarnings("17999999", "JPY")).toBe("0");
    expect(roundEarnings("18000000", "JPY")).toBe("1");
    expect(roundEarnings("18000000", "KRW")).toBe("1");
  });

  it("keeps all digits with large rates and rejects early per-slice rounding", () => {
    expect(roundEarnings("360000000000000003600000", "USD")).toBe("10000000000000000.10");
    const slice = 90_000;
    expect(roundEarnings(String(slice), "USD")).toBe("0.00");
    expect(roundEarnings(String(slice + slice), "USD")).toBe("0.01");
  });
});

it("formats signed balances to the currency precision", () => {
  expect(formatMinorUnits(-1n, "EUR")).toBe("-0.01");
  expect(formatMinorUnits(-123n, "EUR")).toBe("-1.23");
  expect(formatMinorUnits(-1n, "JPY")).toBe("-1");
});

describe("earnings totals", () => {
  it("keeps currencies and scopes separate and distinguishes a zero rate from no rate", () => {
    const totals = readEarningsTotals([
      {
        projectId: null,
        currency: "JPY",
        weekSeconds: 30,
        daySeconds: 0,
        weekRateUnitsSeconds: "18000000",
        dayRateUnitsSeconds: null,
      },
      {
        projectId: null,
        currency: "USD",
        weekSeconds: 15,
        daySeconds: 15,
        weekRateUnitsSeconds: "0",
        dayRateUnitsSeconds: "0",
      },
      {
        projectId: "project",
        currency: "USD",
        weekSeconds: 15,
        daySeconds: 15,
        weekRateUnitsSeconds: "0",
        dayRateUnitsSeconds: "0",
      },
      {
        projectId: null,
        currency: null,
        weekSeconds: 10,
        daySeconds: 5,
        weekRateUnitsSeconds: null,
        dayRateUnitsSeconds: null,
      },
    ]);

    expect(totals.get(null)).toEqual({
      week: {
        billableSeconds: 55,
        noRateSeconds: 10,
        amounts: [
          { currency: "JPY", amount: "1" },
          { currency: "USD", amount: "0.00" },
        ],
      },
      day: {
        billableSeconds: 20,
        noRateSeconds: 5,
        amounts: [{ currency: "USD", amount: "0.00" }],
      },
    });
    const project = {
      billableSeconds: 15,
      noRateSeconds: 0,
      amounts: [{ currency: "USD", amount: "0.00" }],
    };
    expect(totals.get("project")).toEqual({ week: project, day: project });
    expect(totals.get("empty") ?? emptyEarnings()).toEqual({
      week: { billableSeconds: 0, noRateSeconds: 0, amounts: [] },
      day: { billableSeconds: 0, noRateSeconds: 0, amounts: [] },
    });
  });
});
