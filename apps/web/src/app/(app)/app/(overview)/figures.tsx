import { Temporal } from "@js-temporal/polyfill";
import { Figure, FigureStrip } from "@/components/ui/summary";
import { MonthLabel, Amounts, Missing } from "@/components/app/overview/metrics";
import { duration } from "@/components/app/time-entries/duration";
import { money as amount, shortDuration } from "@/lib/display";
import { figures, type Period, type Data } from "./read";
import { projectShare } from "./activity-data";

export function Figures({
  work,
  saved,
  active,
  money,
  loadingWork,
  loadingMoney,
  period,
  base,
}: {
  work?: Data["work"];
  saved?: Data["saved"];
  active: boolean;
  money?: Data["money"];
  loadingWork: boolean;
  loadingMoney: boolean;
  period: Period;
  base: string;
}) {
  const totals = work && figures(work, period);
  const finance = money && { history: money };
  const missing = money?.periods[0]?.noRateSeconds ?? 0;
  const weekday = Temporal.PlainDate.from(period.today).dayOfWeek;
  const week = ["Mon", "Mon–Tue", "Mon–Wed", "Mon–Thu", "Mon–Fri", "Mon–Sat", "Mon–Sun"][
    weekday - 1
  ];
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
          {totals?.today !== undefined ? shortDuration(totals.today) : undefined}
        </Figure>
        <Figure
          loading={loadingWork}
          icon="calendar"
          label="Worked this week"
          note={
            totals && (
              <>
                {week} · {shortDuration(totals.week / weekday)} daily avg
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
                title={duration(missing) + " without a rate"}
              >
                ⚠ {shortDuration(missing)} · Set rate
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
          {earnings &&
            (earnings.length ? (
              earnings.map((r) => (
                <span
                  key={r.currency}
                  className="block"
                  title={r.totals.estimated + " " + r.currency}
                >
                  {amount(r.totals.estimated, r.currency, true)}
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
        <summary className="mt-1 w-fit cursor-pointer rounded-md">Show details</summary>
        <div className="mt-2 grid gap-1">
          <p>
            Time zone: {period.zone} · <MonthLabel from={period.from} /> · The running timer is not
            included.
          </p>
          {totals && (
            <>
              <p>Worked today · {duration(totals.today ?? 0)}</p>
              <p>This week · Monday to Sunday · {duration(totals.week)}</p>
              <p>This month · {duration(totals.seconds)}</p>
              <p>Billable this month · {duration(totals.billable)}</p>
              {totals.undecided > 0 && (
                <p>Without a billing decision · {duration(totals.undecided)}</p>
              )}
            </>
          )}
          {finance && (
            <>
              <p>
                Estimated earnings this month
                <Amounts finance={finance} field="estimated" />
              </p>
              <p>
                Received this month
                <Amounts finance={finance} field="received" />
              </p>
              {missing > 0 && (
                <p>
                  <Missing finance={finance} /> ·{" "}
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
