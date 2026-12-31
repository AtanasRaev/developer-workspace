import { buttonVariants } from "@/components/ui/button";
import type { Saved } from "./change";
const RATE_TIME = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "UTC",
});

export function RateHistory({
  rates,
  pagePath,
  cursor,
}: {
  rates: Saved["rates"];
  pagePath: string;
  cursor?: string;
}) {
  return (
    <section aria-labelledby="rate-history" className="grid gap-3">
      <h2 id="rate-history" className="font-semibold">
        Rate history
      </h2>
      {rates.items.length > 0 ? (
        <ul
          aria-label="Rate history"
          className="divide-y divide-border rounded-lg border border-border"
        >
          {rates.items.map((rate) => (
            <li
              key={rate.revision}
              className="flex flex-wrap justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm"
            >
              <span className="font-medium tabular-nums">
                {rate.amount} {rate.currency}
              </span>
              {rate.effectiveAt && (
                <time dateTime={rate.effectiveAt} className="text-muted-foreground">
                  {RATE_TIME.format(new Date(rate.effectiveAt))} UTC
                </time>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No rate history.</p>
      )}
      {cursor || rates.pagination.nextCursor ? (
        <nav aria-label="Rate history pages" className="flex flex-wrap gap-2">
          {cursor ? (
            <a href={pagePath} className={buttonVariants({ variant: "outline" })}>
              Latest rates
            </a>
          ) : null}
          {rates.pagination.nextCursor ? (
            <a
              href={`${pagePath}?${new URLSearchParams({ cursor: rates.pagination.nextCursor })}`}
              className={buttonVariants({ variant: "outline" })}
            >
              Earlier rates
            </a>
          ) : null}
        </nav>
      ) : null}
    </section>
  );
}
