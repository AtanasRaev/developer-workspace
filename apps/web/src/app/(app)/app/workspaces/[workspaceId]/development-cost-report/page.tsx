import { FinanceHeader } from "../finance-header";
import { ProjectMark } from "@/components/ui/project-mark";
import { SavedEntryDateRange } from "@devws/contracts";
import type { Metadata } from "next";
import { OverviewLink } from "@/components/app/overview-link";
import { formatDuration } from "@/components/app/time-entries/duration";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api/errors";
import { requirePageSession } from "@/lib/page-session";
import { getDevelopmentCostReport } from "@/modules/finance/development-cost-report";
import { MAX_SAVED_ENTRY_RANGE_DAYS } from "@/modules/time-tracking/saved-entry-range";
import { loadProjectPage } from "../projects/page-data";

export const metadata: Metadata = { title: "Development cost report · DevAxis" };

function duration(seconds: number) {
  return formatDuration(seconds) || "0 s";
}

export default async function DevelopmentCostReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const principal = await requirePageSession();
  const [{ workspaceId }, search] = await Promise.all([params, searchParams]);
  const today = new Date().toISOString().slice(0, 10);
  const defaults = { start: `${today.slice(0, 7)}-01`, end: today };
  const parsed = SavedEntryDateRange.safeParse(Object.keys(search).length ? search : defaults);
  const dates = parsed.success ? parsed.data : defaults;
  const { report, notice } = await loadProjectPage(async () => {
    try {
      const result = await getDevelopmentCostReport(principal, workspaceId, dates);
      return parsed.success
        ? { report: result }
        : { notice: "Enter a valid start date and end date." };
    } catch (error) {
      if (!(error instanceof ApiError)) throw error;
      if (error.code === "DEVELOPMENT_COST_REPORT_LIMIT") return { notice: error.message };
      if (error.code !== "VALIDATION_ERROR") throw error;
      return {
        notice:
          error.details?.[0]?.code === "reversed_range"
            ? "Enter an end date on or after the start date."
            : `Select a range of up to ${MAX_SAVED_ENTRY_RANGE_DAYS} days.`,
      };
    }
  });

  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 grid-cols-1 gap-5">
      <FinanceHeader
        workspaceId={workspaceId}
        userId={principal.userId}
        current="development-cost-report"
      />
      <OverviewLink className="w-fit text-sm underline underline-offset-4">
        Back to overview
      </OverviewLink>
      <form method="get" className="flex flex-wrap items-end gap-3">
        <label className="grid min-w-0 gap-1 text-sm font-medium">
          Start date (UTC)
          <Input name="start" type="date" defaultValue={dates.start} required />
        </label>
        <label className="grid min-w-0 gap-1 text-sm font-medium">
          End date (UTC)
          <Input name="end" type="date" defaultValue={dates.end} required />
        </label>
        <Button type="submit">Show report</Button>
      </form>
      {notice ? <p role="status">{notice}</p> : null}
      {report ? (
        <>
          <p className="text-sm text-muted-foreground">
            Both dates are included. Time uses the saved entry start date. Balances cover only
            invoices finalized in this range. They include payments dated through{" "}
            <time className="whitespace-nowrap" dateTime={report.end}>
              {report.end}
            </time>{" "}
            and reversals recorded by the end of that UTC date.
          </p>
          {report.projects.length ? (
            <ul className="grid min-w-0 gap-4">
              {report.projects.map((project) => (
                <li key={project.projectId} className="grid min-w-0 gap-3 rounded-lg border p-4">
                  <div>
                    <h2 className="font-semibold wrap-anywhere">
                      <ProjectMark
                        id={project.projectId}
                        name={project.projectLabel}
                        color={project.projectColor}
                        icon={project.projectIcon}
                      />
                    </h2>
                    {project.duplicateName ? (
                      <p className="text-sm wrap-anywhere text-muted-foreground">
                        Project ID {project.projectId}
                      </p>
                    ) : null}
                    {project.archived ? (
                      <p className="text-sm text-muted-foreground">Archived</p>
                    ) : null}
                  </div>
                  <dl className="grid gap-2 text-sm sm:grid-cols-2">
                    <div>
                      <dt className="text-muted-foreground">Total tracked time</dt>
                      <dd>{duration(project.trackedSeconds)}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Billable time without a rate</dt>
                      <dd>{duration(project.unratedBillableSeconds)}</dd>
                    </div>
                  </dl>
                  {project.currencies.length ? (
                    <ul className="divide-y border-t" aria-label="Amounts by currency">
                      {project.currencies.map((row) => (
                        <li
                          key={row.currency}
                          className="grid gap-2 py-3 last:pb-0 sm:grid-cols-[4rem_1fr]"
                        >
                          <h3 className="text-sm font-semibold">{row.currency}</h3>
                          <dl className="grid min-w-0 grid-cols-2 gap-3 text-sm wrap-anywhere tabular-nums lg:grid-cols-3">
                            <div>
                              <dt className="text-muted-foreground">Priced billable time</dt>
                              <dd>{duration(row.pricedBillableSeconds)}</dd>
                            </div>
                            <div>
                              <dt className="text-muted-foreground">Billable amount</dt>
                              <dd>
                                {row.billableAmount} {row.currency}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-muted-foreground">Finalized invoices</dt>
                              <dd>
                                {row.finalizedInvoiceTotal} {row.currency}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-muted-foreground">
                                Net paid on selected invoices
                              </dt>
                              <dd>
                                {row.netPaid} {row.currency}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-muted-foreground">
                                Outstanding on selected invoices
                              </dt>
                              <dd>
                                {row.outstanding} {row.currency}
                              </dd>
                            </div>
                            {row.budget ? (
                              <div>
                                <dt className="text-muted-foreground">
                                  Period usage against the current budget
                                </dt>
                                <dd>
                                  {row.budget.usagePercent}% of {row.budget.amount} {row.currency}
                                </dd>
                              </div>
                            ) : null}
                          </dl>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p>No saved time or finalized invoices match these dates.</p>
          )}
        </>
      ) : null}
    </main>
  );
}
