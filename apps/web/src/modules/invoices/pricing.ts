import type { InvoicePickerItem } from "@devws/contracts";
import {
  formatMinorUnits,
  parseDecimalUnits,
  roundEarningsMinorUnits,
} from "../finance/summary-totals";

// Start a new total for a standalone estimate. For a draft, add lines in work order.
export function invoicePricing(currency: InvoicePickerItem["currency"]) {
  let numerator = 0n;
  let rounded = 0n;
  function addLine(parts: InvoicePickerItem["rateParts"]) {
    const before = rounded;
    const rateBreakdown = parts.map((part) => {
      numerator += parseDecimalUnits(part.hourlyRate, 4) * BigInt(part.billableSeconds);
      const next = roundEarningsMinorUnits(numerator, currency);
      const amount = formatMinorUnits(next - rounded, currency);
      rounded = next;
      return { ...part, amount };
    });
    return { amount: formatMinorUnits(rounded - before, currency), rateBreakdown };
  }
  return { addLine, total: () => formatMinorUnits(rounded, currency) };
}
