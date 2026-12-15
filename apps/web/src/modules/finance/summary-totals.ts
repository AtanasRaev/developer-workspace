import type { EarningsTotal } from "@devws/contracts";
import {
  projectCurrencyMinorUnitDigits,
  type ProjectCurrency,
} from "@devws/contracts/project-values";

/** Rate units are ten-thousandths of one currency unit per hour. */
export function roundEarningsMinorUnits(rateUnitsSeconds: bigint, currency: ProjectCurrency) {
  const digits = projectCurrencyMinorUnitDigits(currency);
  const divisor = 3_600n * 10n ** BigInt(4 - digits);
  return (rateUnitsSeconds + divisor / 2n) / divisor;
}

/** Convert a validated decimal string without rounding. */
export function parseDecimalUnits(amount: string, digits: number): bigint {
  const [whole, fraction = ""] = amount.split(".");
  if (fraction.length > digits) throw new RangeError("Amount exceeds the required precision.");
  return BigInt(whole + fraction.padEnd(digits, "0"));
}

export function formatMinorUnits(minorUnits: bigint, currency: ProjectCurrency): string {
  const digits = projectCurrencyMinorUnitDigits(currency);
  if (digits === 0) return minorUnits.toString();
  const magnitude = minorUnits < 0n ? -minorUnits : minorUnits;
  const sign = minorUnits < 0n ? "-" : "";
  const amount = magnitude.toString().padStart(digits + 1, "0");
  return `${sign}${amount.slice(0, -digits)}.${amount.slice(-digits)}`;
}

export function roundEarnings(rateUnitsSeconds: string, currency: ProjectCurrency): string {
  return formatMinorUnits(roundEarningsMinorUnits(BigInt(rateUnitsSeconds), currency), currency);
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
