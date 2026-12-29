import type { CompletedTimerSessionDetail } from "@devws/contracts";
import Link from "next/link";
import { formatDuration } from "../time-entries/duration";
import { toLocalTime } from "../time-entries/to-local-time";

type Interval = CompletedTimerSessionDetail["intervals"][number];

function Billing({
  interval,
  projectPath,
  archived,
}: {
  interval: Interval;
  projectPath: string;
  archived: boolean;
}) {
  const { billable, amounts, hasMissingRate, invoice, entryId } = interval;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1 sm:col-start-2">
      <span>
        {billable === true
          ? "Billable"
          : billable === false
            ? "Non-billable"
            : "Billing not decided"}
      </span>
      {amounts?.map(({ currency, amount }) => (
        <span className="font-medium" key={currency}>
          {currency} {amount}
        </span>
      ))}
      {hasMissingRate && <span>Missing rate</span>}
      {invoice && (
        <Link
          className="underline underline-offset-4"
          href={projectPath + "/invoices/" + invoice.id}
        >
          {invoice.state === "draft" ? "Draft invoice" : "Invoice " + invoice.number}
          {invoice.changed && " · Changed"}
        </Link>
      )}
      {!archived && entryId && (
        <Link
          className="ml-auto font-medium text-accent-foreground underline underline-offset-4"
          href={projectPath + "/time-entries/" + entryId}
        >
          Correct
        </Link>
      )}
    </div>
  );
}

export function SessionTimeline({
  session,
  zone,
  supported,
  projectPath,
  owner,
  archived,
}: {
  session: CompletedTimerSessionDetail;
  zone: string;
  supported: boolean;
  projectPath: string;
  owner: boolean;
  archived: boolean;
}) {
  const { intervals, pauses, startedAt, stoppedAt, workedSeconds, pausedSeconds } = session;
  const end = intervals.at(-1)?.endsAt;
  const rows = [
    ...intervals.map((interval) => ({ interval, work: true })),
    ...pauses.map((interval) => ({ interval, work: false })),
  ].sort((a, b) => Date.parse(a.interval.startsAt) - Date.parse(b.interval.startsAt));
  function stamp(value: string) {
    const local = toLocalTime(value, zone);
    return (
      <time dateTime={value} className="inline-block">
        {local.value} UTC{local.offset}
      </time>
    );
  }
  return (
    <section className="grid min-w-0 gap-3 text-sm tabular-nums">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-semibold">Intervals and pauses</h2>
        <p className="text-muted-foreground">
          {supported ? zone : "Your time zone is unavailable. The server used UTC."}
        </p>
      </div>
      {startedAt && end && workedSeconds !== null && pausedSeconds !== null ? (
        <>
          <dl className="grid min-w-0 gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto_auto] lg:gap-6 [&_dd]:font-medium [&_dt]:text-muted-foreground">
            <div>
              <dt>Start</dt>
              <dd>{stamp(startedAt)}</dd>
            </div>
            <div>
              <dt>End</dt>
              <dd>{stamp(end)}</dd>
            </div>
            <div>
              <dt>Work</dt>
              <dd>{formatDuration(workedSeconds) || "0 s"}</dd>
            </div>
            <div>
              <dt>Pauses</dt>
              <dd>{formatDuration(pausedSeconds) || "0 s"}</dd>
            </div>
          </dl>
          {Date.parse(end) !== Date.parse(stoppedAt) && <p>Timer stopped {stamp(stoppedAt)}</p>}
          <ol
            aria-label="Intervals and pauses"
            className="grid min-w-0 divide-y overflow-hidden rounded-xl border bg-card"
          >
            {rows.map(({ interval, work }) => (
              <li
                key={interval.startsAt}
                className={
                  "grid min-w-0 gap-x-4 gap-y-2 px-4 py-3 sm:grid-cols-[8rem_minmax(0,1fr)] " +
                  (work ? "" : "bg-muted text-muted-foreground")
                }
              >
                <div className="flex flex-wrap gap-x-2 font-medium sm:flex-col">
                  <span>{work ? "Work" : "Pause"}</span>
                  <span>{formatDuration(interval.durationSeconds)}</span>
                </div>
                <div className="flex flex-wrap items-center gap-x-2">
                  {stamp(interval.startsAt)} <span>to</span> {stamp(interval.endsAt)}
                </div>
                {work && owner && (
                  <Billing interval={interval} projectPath={projectPath} archived={archived} />
                )}
              </li>
            ))}
          </ol>
        </>
      ) : (
        <>
          <p>Timer stopped {stamp(stoppedAt)}</p>
          <p>No recorded intervals</p>
        </>
      )}
    </section>
  );
}
