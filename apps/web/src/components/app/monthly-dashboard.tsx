import { ProjectMark } from "@/components/ui/project-mark";
import { DashboardHistoryRefresh } from "@/components/app/dashboard-history-refresh";
import { formatDuration } from "@/components/app/time-entries/duration";
import { toLocalTime } from "@/components/app/time-entries/local-time";
import { Button } from "@/components/ui/button";
import type { getMonthlyDashboard } from "@/modules/time-tracking/monthly-dashboard";

type Dashboard = Awaited<ReturnType<typeof getMonthlyDashboard>>;

const monthFormat = new Intl.DateTimeFormat("en", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

export function MonthlyDashboard({ dashboard }: { dashboard: Dashboard }) {
  const { workspaceId, month, timeZone, timeZoneFallback, sampledAt, durationSeconds, earnings } =
    dashboard;
  const sampledInstant = sampledAt.toISOString();
  const localSample = toLocalTime(sampledInstant, timeZone);
  return (
    <section
      aria-labelledby="monthly-dashboard"
      className="grid w-full min-w-0 gap-4 border-t pt-4"
    >
      <DashboardHistoryRefresh />
      <header className="grid gap-1">
        <h2 id="monthly-dashboard" className="font-semibold">
          This month
        </h2>
        <p className="text-sm font-medium">
          <time dateTime={month}>{monthFormat.format(new Date(`${month}-01T00:00:00Z`))}</time>
        </p>
        <p className="text-sm wrap-anywhere text-muted-foreground">
          {timeZoneFallback
            ? "Your time zone is unavailable. This month uses UTC."
            : `Time zone: ${timeZone}`}
        </p>
        <p className="text-sm wrap-anywhere text-muted-foreground">
          Snapshot at{" "}
          <time dateTime={sampledInstant}>
            {localSample.value} UTC{localSample.offset}
          </time>
        </p>
      </header>
      {durationSeconds === 0 ? <p className="text-sm">No time recorded this month.</p> : null}
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground">Recorded time</dt>
          <dd className="font-medium tabular-nums">{formatDuration(durationSeconds) || "0 s"}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Billable time</dt>
          <dd className="font-medium tabular-nums">
            {formatDuration(earnings.billableSeconds) || "0 s"}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Billable time without a rate</dt>
          <dd className="font-medium tabular-nums">
            {formatDuration(earnings.noRateSeconds) || "0 s"}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Estimated earnings</dt>
          <dd>
            {earnings.amounts.length > 0 ? (
              <ul className="font-medium wrap-anywhere tabular-nums">
                {earnings.amounts.map(({ currency, amount }) => (
                  <li key={currency}>
                    {currency} {amount}
                  </li>
                ))}
              </ul>
            ) : (
              "No estimate available"
            )}
          </dd>
        </div>
      </dl>
      <section aria-labelledby="dashboard-timer" className="grid gap-1 text-sm">
        <h3 id="dashboard-timer" className="font-semibold">
          Timer
        </h3>
        {dashboard.timer ? (
          <p>
            {dashboard.timer.state === "RUNNING" ? "Running" : "Paused"}
            {" · "}
            <a
              href={`/app/workspaces/${workspaceId}/projects/${dashboard.timer.projectId}/time-entries`}
              className="inline-flex max-w-full align-middle font-medium wrap-anywhere underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring"
            >
              <ProjectMark
                id={dashboard.timer.projectId}
                name={dashboard.timer.projectName}
                color={dashboard.timer.projectColor}
                icon={dashboard.timer.projectIcon}
              />
            </a>
          </p>
        ) : (
          <p>No unfinished timer.</p>
        )}
      </section>
      <form method="get" action="/app">
        <Button type="submit" variant="outline">
          Refresh
        </Button>
      </form>
    </section>
  );
}
