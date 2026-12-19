# Billable hours and estimated earnings

## Approved scope (Implemented, v0.1 sixth slice)

The Personal workspace owner sees **Earnings** in the weekly **Time** overview. Show billable time, billable time without a rate, and estimated amounts by currency for the week, the selected day, and each project. Include archived projects. Use the same calendar boundaries and UTC fallback as **Time**. Only saved entries contribute. Page limits apply to lists. Totals cover the full range.

Invoices, payments, budgets, currency conversion, exports, task attribution, and new reporting periods are outside this slice.

## Billing choices (Implemented, v0.1 sixth slice)

| State                   | Forms and entry details                                                                                                   | Totals                                                                                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Unreviewed              | Existing entries have this state. A correction can preserve it or explicitly select a billing choice.                     | Include the duration in ordinary time only.                                                                                         |
| Non-billable            | The **Billable** checkbox is clear by default for a new manual entry or timer stop. A correction can set this state.      | Include the duration in ordinary time only.                                                                                         |
| Billable with a rate    | Show **Billable**. A zero rate is valid.                                                                                  | Include the duration in billable time and the amount in its currency. Include a currency total of zero if its rate is zero.         |
| Billable without a rate | Show **Billable** and identify the time with **No rate**. One entry can contain both priced time and time without a rate. | Include all billable seconds in billable time. Also count seconds without a rate separately. These seconds have no monetary amount. |

Use the billing choice from a timer stop for all intervals saved by that stop. Paused gaps, unfinished timers, and stops without positive elapsed seconds add no earnings.

## Rate boundaries and corrections (Implemented, v0.1 sixth slice)

Save the rate and currency that apply at the start instant of each worked whole second. Use the saved rate with the latest effective timestamp at or before that instant. If two rates have the same timestamp, use the larger rate revision. Keep the original effective timestamps at millisecond precision.

- If EUR 60.00 takes effect at `10:00:02.250Z`, the seconds that start at `10:00:01Z` and `10:00:02Z` use the earlier rate. The second that starts at `10:00:03Z` uses EUR 60.00.
- If USD 90.00 takes effect at exactly `10:00:05.000Z`, the second that starts at `10:00:05Z` uses USD 90.00. If two rows take effect at that same instant, revision 8 takes precedence over revision 7.
- If a billable entry starts before the first applicable rate, mark those seconds as **No rate**. Retain the priced portion when a later rate applies.

A correction keeps the saved prices for seconds that stay in the entry. It discards prices for removed seconds and uses historical rates for newly added seconds. A change to non-billable keeps the snapshots for the retained seconds. A later change back to billable reuses them. Keep the latest snapshots through interval corrections while the entry is non-billable. A later project rate change does not update saved snapshots.

Keep archived entries available in historical totals and in the read-only entry view. Keep the existing rules that prevent corrections on archived projects.

## Calculation and write safety (Implemented, v0.1 sixth slice)

For each currency, sum the exact products of hourly rate and elapsed seconds. Divide by 3,600 and round once per displayed total. Use half-up rounding to the ISO 4217 minor unit. Currency amounts use decimal strings. Day and project amounts can differ by a minor unit when added and compared with an independently rounded week total.

The supported currencies use two decimal places. JPY and KRW use zero decimal places. See the [ISO 4217 currency list](https://www.six-group.com/dam/download/financial-information/data-center/iso-currrency/lists/list-one.xml).

Check Personal workspace ownership before each read or write. Use the authorized workspace ID in queries. Keep the current workspace and project lock order. Save pricing with the entry or timer stop in the same transaction. An entry correction uses the existing revision check. A stop retry with the same input does not save duplicate intervals. A changed billing choice on the same request key is a conflict.

The additive migration adds a nullable billing choice, a nullable stop receipt choice, and a table of price segments. It does not backfill entries. An older build can still create unreviewed entries and correct entries without snapshots. The database rejects an old correction when new bounds would invalidate saved snapshots. See the [deployment runbook](deployment.md) for recovery.

## Acceptance checks (Implemented, v0.1 sixth slice)

- Check fractional and equal rate timestamps, missing and zero rates, and separate currencies.
- Check rate snapshots on corrections, billing changes, timer stops, stale writes, and retries.
- Check local days across midnight and daylight saving time. Check that week, day, and project totals use the full range with dense history and pagination.
- Check owner access, archive behavior, defaults, and entry status in the browser.
- Apply the migration to empty and populated guarded test schemas. Check previous writer behavior before and after new pricing writes, including data preservation after a rejected correction.
