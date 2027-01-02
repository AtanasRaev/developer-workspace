import { Temporal } from "@js-temporal/polyfill";
import { Figure, FigureStrip } from "@/components/ui/summary";
import { Icon } from "@/components/ui/icon";

import { money as amount, shortDuration, monthLabel, weekLabel, projectShare } from "@/lib/display";
import { figures, type Period, type Data } from "./read";

export function Figures({
  work,
  saved,
  active,
  money,
  loadingWork,
  loadingMoney,
  retryMoney,
  retryWork,
  period,
  base,
}: {
  work?: Data["work"];
  saved?: Data["saved"];
  active: boolean;
  money?: Data["money"];
  loadingWork: boolean;
  loadingMoney: boolean;
  retryMoney: () => void;
  retryWork: () => void;
  period: Period;
  base: string;
}) {
  const totals = work && figures(work, period);
  function failed(retry: () => void) {
    return (
      <span className="flex flex-wrap items-center gap-x-2 text-xs font-normal tracking-normal">
        Could not load{" "}
        <button className="min-h-6 underline" type="button" onClick={retry}>
          Try again
        </button>
      </span>
    );
  }
  const missing = money?.periods[0]?.noRateSeconds ?? 0;
  const weekday = Temporal.PlainDate.from(period.today).dayOfWeek;
  const count = saved?.seconds === totals?.today ? saved?.rows.length : undefined;
  const fallback = work?.timeZoneFallback || money?.timeZoneFallback;
  const earnings = money?.series;
  return (
    <>
      <FigureStrip>
        <Figure
          loading={loadingWork}
          icon="time"
          label="Worked today"
          note={
            totals && (
              <>
                {count !== undefined && count + (count === 1 ? " record" : " records")}
                {active && (count === undefined ? "1 active" : " · 1 active")}
              </>
            )
          }
        >
          {!loadingWork && !work
            ? failed(retryWork)
            : totals?.today !== undefined
              ? shortDuration(totals.today)
              : undefined}
        </Figure>
        <Figure
          loading={loadingWork}
          icon="calendar"
          label="Worked this week"
          note={
            totals && (
              <>
                {weekLabel(weekday)} · {shortDuration(totals.week / weekday)} daily avg
              </>
            )
          }
        >
          {totals && shortDuration(totals.week)}
        </Figure>
        <Figure
          loading={loadingWork}
          icon="calendar"
          label="Worked this month"
          note={
            totals && (
              <>
                {totals.days} active {totals.days === 1 ? "day" : "days"}
              </>
            )
          }
        >
          {totals && shortDuration(totals.seconds)}
        </Figure>
        <Figure
          loading={loadingWork}
          icon="time"
          label="Billable this month"
          note={
            totals && totals.seconds > 0
              ? projectShare(totals.billable, totals.seconds) + " of tracked time"
              : undefined
          }
        >
          {totals && shortDuration(totals.billable)}
        </Figure>
        <Figure
          loading={loadingMoney}
          icon="wallet"
          label="Est. monthly earnings"
          extra={
            missing > 0 && (
              <a
                className="inline-flex items-center gap-1 text-[0.6875rem] text-warning hover:underline"
                href={base + "/finances"}
                title={shortDuration(missing, "exact") + " without a rate"}
              >
                <Icon name="warning" className="size-3.5" /> {shortDuration(missing)} · Set rate
                <span className="sr-only"> for work without a rate</span>
              </a>
            )
          }
          note={earnings?.map((r) => (
            <span key={r.currency} className="block">
              Tracked time · {amount(r.totals.received, r.currency)} received
            </span>
          ))}
        >
          {!loadingMoney && !earnings
            ? failed(retryMoney)
            : earnings &&
              (earnings.length ? (
                earnings.map((r) => (
                  <span
                    key={r.currency}
                    className="block"
                    title={amount(r.totals.estimated, r.currency, "exact")}
                  >
                    {amount(r.totals.estimated, r.currency, "figure")}
                  </span>
                ))
              ) : (
                <span className="block text-xs leading-4 font-normal tracking-normal">
                  No amounts reported
                </span>
              ))}
        </Figure>
      </FigureStrip>
      {fallback && <p>Your time zone is unavailable. The server used UTC.</p>}
      <details className="mx-3 text-xs text-muted-foreground">
        <summary className="mt-1 min-h-6 w-fit cursor-pointer rounded-md py-1">
          Show details
        </summary>
        <div className="mt-2 grid gap-1">
          <p>
            Time zone: {period.zone} ·{" "}
            <time dateTime={period.from.slice(0, 7)}>{monthLabel(period.from)}</time> · The running
            timer is not included.
          </p>
          {totals && (
            <>
              <p>Worked today · {shortDuration(totals.today ?? 0, "exact")}</p>
              <p>This week · Monday to Sunday · {shortDuration(totals.week, "exact")}</p>
              <p>This month · {shortDuration(totals.seconds, "exact")}</p>
              <p>Billable this month · {shortDuration(totals.billable, "exact")}</p>
              {totals.undecided > 0 && (
                <p>Without a billing decision · {shortDuration(totals.undecided, "exact")}</p>
              )}
            </>
          )}
          {money && (
            <>
              {(["estimated", "received"] as const).map((field) => (
                <p key={field}>
                  {field === "estimated" ? "Estimated earnings this month" : "Received this month"}
                  {money.series.length ? (
                    money.series.map((r) => (
                      <span className="block" key={r.currency}>
                        {amount(r.totals[field], r.currency, "exact")}
                      </span>
                    ))
                  ) : (
                    <span className="block">No amounts reported</span>
                  )}
                </p>
              ))}
              {missing > 0 && (
                <p>
                  <span className="text-warning">
                    Billable work without a rate · {shortDuration(missing, "exact")}
                  </span>{" "}
                  ·{" "}
                  <a className="underline" href={base + "/finances"}>
                    Find the projects in Finances and set rates for future work
                  </a>
                </p>
              )}
            </>
          )}
        </div>
      </details>
    </>
  );
}
