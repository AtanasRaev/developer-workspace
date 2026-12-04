import type { EarningsTotal } from "@devws/contracts";
import type { ProjectCurrency } from "@devws/contracts/project-values";

// ISO 4217 List One (SIX), for the currencies in ProjectCurrency.
const minorUnitDigits: Record<ProjectCurrency, 0 | 2> = {
  AUD: 2,
  BRL: 2,
  CAD: 2,
  CHF: 2,
  CNY: 2,
  CZK: 2,
  DKK: 2,
  EUR: 2,
  GBP: 2,
  HKD: 2,
  INR: 2,
  JPY: 0,
  KRW: 0,
  MXN: 2,
  NOK: 2,
  NZD: 2,
  PLN: 2,
  RON: 2,
  SEK: 2,
  SGD: 2,
  TRY: 2,
  USD: 2,
  ZAR: 2,
};

/** Rate units are ten-thousandths of one currency unit per hour. */
export function roundEarnings(rateUnitsSeconds: string, currency: ProjectCurrency): string {
  const digits = minorUnitDigits[currency];
  const divisor = 3_600n * 10n ** BigInt(4 - digits);
  const minorUnits = (BigInt(rateUnitsSeconds) + divisor / 2n) / divisor;
  const amount = minorUnits.toString().padStart(digits + 1, "0");
  return digits === 0 ? amount : `${amount.slice(0, -digits)}.${amount.slice(-digits)}`;
}

export interface EarningsQueryRow {
  projectId: string | null;
  currency: ProjectCurrency | null;
  weekSeconds: number;
  daySeconds: number;
  weekRateUnitsSeconds: string | null;
  dayRateUnitsSeconds: string | null;
}

interface EarningsByPeriod {
  week: EarningsTotal;
  day: EarningsTotal;
}

function emptyEarningsTotal(): EarningsTotal {
  return { billableSeconds: 0, noRateSeconds: 0, amounts: [] };
}

export function emptyEarnings(): EarningsByPeriod {
  return { week: emptyEarningsTotal(), day: emptyEarningsTotal() };
}

function addCurrencyTotal(
  total: EarningsTotal,
  currency: ProjectCurrency | null,
  seconds: number,
  rateUnitsSeconds: string | null,
) {
  if (seconds === 0) return;
  total.billableSeconds += seconds;
  if (currency === null) {
    total.noRateSeconds += seconds;
  } else {
    if (rateUnitsSeconds === null) throw new Error("Missing earnings numerator.");
    total.amounts.push({ currency, amount: roundEarnings(rateUnitsSeconds, currency) });
  }
}

export interface EarningsCurrencyRow {
  currency: ProjectCurrency | null;
  seconds: number;
  rateUnitsSeconds: string | null;
}

export function readCurrencyEarnings(rows: EarningsCurrencyRow[]): EarningsTotal {
  const total = emptyEarningsTotal();
  for (const { currency, seconds, rateUnitsSeconds } of rows) {
    addCurrencyTotal(total, currency, seconds, rateUnitsSeconds);
  }
  return total;
}

export function readEarningsTotals(rows: EarningsQueryRow[]): Map<string | null, EarningsByPeriod> {
  const totals = new Map<string | null, EarningsByPeriod>();
  for (const row of rows) {
    let total = totals.get(row.projectId);
    if (!total) {
      total = emptyEarnings();
      totals.set(row.projectId, total);
    }
    addCurrencyTotal(total.week, row.currency, row.weekSeconds, row.weekRateUnitsSeconds);
    addCurrencyTotal(total.day, row.currency, row.daySeconds, row.dayRateUnitsSeconds);
  }
  return totals;
}
