import type { TimeEntryItem } from "@devws/contracts";
import { formatDuration } from "./duration";
import { toLocalTime } from "./local-time";

function LocalDateTime({ instant, timeZone }: { instant: string; timeZone: string }) {
  const { value, offset } = toLocalTime(instant, timeZone);
  return (
    <time dateTime={instant}>
      {value} UTC{offset}
    </time>
  );
}

export function TimeEntryDetails({
  entry,
  timeZone,
}: {
  entry: Pick<
    TimeEntryItem,
    "startsAt" | "endsAt" | "durationSeconds" | "billable" | "hasMissingRate"
  >;
  timeZone: string;
}) {
  return (
    <dl className="grid gap-3 text-sm sm:grid-cols-[1fr_1fr_auto]">
      <div className="min-w-0 wrap-anywhere">
        <dt className="font-semibold">Start</dt>
        <dd>
          <LocalDateTime instant={entry.startsAt} timeZone={timeZone} />
        </dd>
      </div>
      <div className="min-w-0 wrap-anywhere">
        <dt className="font-semibold">End</dt>
        <dd>
          <LocalDateTime instant={entry.endsAt} timeZone={timeZone} />
        </dd>
      </div>
      <div className="min-w-0 wrap-anywhere">
        <dt className="font-semibold">Duration</dt>
        <dd>{formatDuration(entry.durationSeconds)}</dd>
      </div>
      <div className="min-w-0 wrap-anywhere sm:col-span-3">
        <dt className="font-semibold">Entry billing status</dt>
        <dd>
          {entry.billable === null
            ? "Unreviewed"
            : entry.billable
              ? entry.hasMissingRate
                ? "Billable · Time without a rate"
                : "Billable"
              : "Non-billable"}
        </dd>
      </div>
    </dl>
  );
}

export function TimeEntryZone({ timeZone, supported }: { timeZone: string; supported: boolean }) {
  return (
    <p className="text-sm wrap-anywhere text-muted-foreground">
      {supported
        ? `Time zone: ${timeZone}`
        : "Your time zone is unavailable. Entries are shown in UTC. Manual changes require a supported time zone."}
    </p>
  );
}
