import { reportPeriod } from "@/components/app/finance-data";
import { OverviewLink } from "@/components/app/overview-link";
import type { Params } from "@/components/app/work-history/query";
import { ApiError } from "@/lib/api/errors";
import { localCalendar } from "@/lib/calendar-range";
import { requirePageSession } from "@/lib/page-session";
import { getDevelopmentCostReport } from "@/modules/finance/development-cost-report";
import { ownerRead } from "@/modules/finance/owner-read";
import { invoiceClock } from "@/modules/invoices/clock";
import { FinanceHeader } from "../finance-header";
import { PeriodControls } from "../finances/controls";
import { loadProjectPage } from "../projects/page-data";
import { DownloadCsv } from "./download";
import { Projects } from "./projects";

export const metadata = { title: "Development cost report · DevAxis" };

export default async function DevelopmentCostReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Params>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const { workspaceId } = await params;
  const path = `/app/workspaces/${workspaceId}`;
  const reportPath = path + "/development-cost-report";
  const clock = await loadProjectPage(() =>
    ownerRead(principal, workspaceId, (db, _id, userId) => invoiceClock(db, userId, "read")),
  );
  const { local, timeZoneFallback } = localCalendar(clock.now, clock.timezone);
  const period = reportPeriod(await searchParams, local.toPlainDate());
  const header = (
    <FinanceHeader
      workspaceId={workspaceId}
      userId={principal.userId}
      current="development-cost-report"
    />
  );
  const layout = "grid min-w-0 grid-cols-1 gap-5 text-sm wrap-anywhere";
  if (!period)
    return (
      <main id="main-content" tabIndex={-1} className={layout}>
        {header}
        <p>
          Check both dates. Select up to 366 days. The end date must be on or after the start date.
        </p>
        <a className="w-fit underline" href={reportPath}>
          Back to this month
        </a>
      </main>
    );
  const { from, to } = period.dates;
  const query = { start: from, end: to, dates: "local" } as const;
  const report = await loadProjectPage(async () => {
    try {
      return await getDevelopmentCostReport(principal, workspaceId, query);
    } catch (error) {
      if (error instanceof ApiError && error.code === "DEVELOPMENT_COST_REPORT_LIMIT") return null;
      throw error;
    }
  });
  const timeZone = report?.timeZone ?? local.timeZoneId;
  return (
    <main id="main-content" tabIndex={-1} className={layout}>
      {header}
      <PeriodControls
        report
        path={reportPath}
        period={period}
        now={clock.now}
        zone={{
          timeZone,
          timeZoneFallback: report?.timeZoneFallback ?? timeZoneFallback,
        }}
      />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>
          Reports cover the whole workspace. Use{" "}
          <a className="underline" href={path + "/finances?" + new URLSearchParams(period.dates)}>
            Overview filters
          </a>{" "}
          for a project, client or currency.
        </p>
        {report && (
          <DownloadCsv
            timeZone={timeZone}
            start={from}
            end={to}
            reportPath={reportPath}
            href={`/api/v1/workspaces/${workspaceId}/development-cost-report.csv?${new URLSearchParams(query)}`}
          />
        )}
      </div>
      {!report ? (
        <p role="status">More than 500 projects match these dates. Select a shorter range.</p>
      ) : report.projects.length ? (
        <section className="grid min-w-0 grid-cols-1 gap-3">
          <h2 id="projects" className="text-lg font-semibold">
            Projects
          </h2>
          <p>
            Paid and open amounts cover only invoices finalized in this period. They include
            payments and reversals through{" "}
            <time className="whitespace-nowrap" dateTime={to}>
              {to}
            </time>
            . Overview shows payments by payment date and open amounts for all time.
          </p>
          <Projects path={path} projects={report.projects} />
        </section>
      ) : (
        <p>No saved time or finalized invoices match these dates.</p>
      )}
      <div className="flex flex-wrap justify-between gap-3 text-muted-foreground">
        <p>
          <a className="underline" href={path + "/time?view=week#timesheet-export"}>
            Timesheet export
          </a>{" "}
          uses UTC dates.
        </p>
        <OverviewLink className="underline">Back to overview</OverviewLink>
      </div>
    </main>
  );
}
