import { getProjectTimer } from "@/modules/time-tracking/timer";
import { TimeTimer } from "@/components/app/work-history/time-timer";
import { Tabs } from "@/components/ui/surfaces";
import { getPageMe } from "@/modules/identity/me";
import { localCalendar } from "@/lib/calendar-range";
import { requireWorkspaceMember } from "@/modules/workspaces/authorization";
import { getWorkspaceSummary } from "@/modules/workspaces/queries";
import { searchWorkHistory } from "@/modules/time-tracking/work-history";
import { projectChoices } from "@/components/app/project-choices";
import { distinctNames } from "@/components/app/task-directory/choices";
import { matchesRole, parse, query as historyQuery } from "@/components/app/work-history/query";
import { Sessions } from "@/components/app/work-history/sessions";
import { ProjectMark } from "@/components/ui/project-mark";
import {
  type FlatProjectDisplay,
  type EarningsTotal,
  TimeSummaryQuery,
  TimeSummaryQueryDate,
} from "@devws/contracts";
import type { Metadata } from "next";
import Link from "next/link";
import { OverviewLink } from "@/components/app/overview-link";
import { formatDuration } from "@/components/app/time-entries/duration";
import { TimeEntryDetails, TimeEntryZone } from "@/components/app/time-entries/time-entry-details";
import { TimesheetCsvForm } from "@/components/app/time-entries/timesheet-csv-form";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api/errors";
import { requirePageSession } from "@/lib/page-session";
import { getTimeSummary } from "@/modules/time-tracking/summary";
import { loadProjectPage } from "../projects/page-data";

export const metadata: Metadata = { title: "Time overview · DevAxis" };

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

function duration(seconds: number) {
  return formatDuration(seconds) || "0 s";
}

function EarningsFigures({ total }: { total: EarningsTotal }) {
  return (
    <dl className="grid gap-1 text-sm">
      <div>
        <dt className="text-muted-foreground">Billable time</dt>
        <dd>{duration(total.billableSeconds)}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Billable time without a rate</dt>
        <dd>{duration(total.noRateSeconds)}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">Estimated earnings</dt>
        <dd>
          {total.amounts.length > 0 ? (
            <ul className="wrap-anywhere tabular-nums">
              {total.amounts.map(({ currency, amount }) => (
                <li key={currency}>
                  {currency} {amount}
                </li>
              ))}
            </ul>
          ) : (
            "None"
          )}
        </dd>
      </div>
    </dl>
  );
}

function summaryHref(
  path: string,
  date: string,
  projectCursor?: string | null,
  entryCursor?: string | null,
) {
  const search = new URLSearchParams({ date });
  if (projectCursor) search.set("projectCursor", projectCursor);
  if (entryCursor) search.set("entryCursor", entryCursor);
  return `${path}?${search}`;
}

function PageLinks({
  label,
  firstHref,
  nextHref,
}: {
  label: string;
  firstHref?: string;
  nextHref?: string;
}) {
  if (!firstHref && !nextHref) return null;
  return (
    <nav aria-label={label} className="flex flex-wrap gap-2">
      {firstHref ? (
        <Link href={firstHref} prefetch={false} className={buttonVariants({ variant: "outline" })}>
          First page
        </Link>
      ) : null}
      {nextHref ? (
        <Link href={nextHref} prefetch={false} className={buttonVariants({ variant: "outline" })}>
          Next page
        </Link>
      ) : null}
    </nav>
  );
}

function ProjectName({
  project,
}: {
  project: FlatProjectDisplay & {
    projectId: string;
    projectName: string;
    projectArchived: boolean;
  };
}) {
  return (
    <span className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
      <span className="min-w-0 font-semibold wrap-anywhere">
        <ProjectMark
          id={project.projectId}
          name={project.projectName}
          color={project.projectColor}
          icon={project.projectIcon}
        />
      </span>
      {project.projectArchived ? (
        <span className="text-sm text-muted-foreground">Archived</span>
      ) : null}
    </span>
  );
}

interface TimeOverviewPageProps {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function TimeOverviewPage({ params, searchParams }: TimeOverviewPageProps) {
  const principal = await requirePageSession();
  const [{ workspaceId }, paramsForPage] = await Promise.all([params, searchParams]);
  const { date, projectCursor, entryCursor, view } = paramsForPage;
  const workspace = await loadProjectPage(async () =>
    getWorkspaceSummary(await requireWorkspaceMember(principal, workspaceId)),
  );
  const owner = workspace.role === "OWNER" && workspace.ownerId === principal.userId;
  const showWeek =
    owner &&
    (view === "week" ||
      date !== undefined ||
      projectCursor !== undefined ||
      entryCursor !== undefined);
  const path = `/app/workspaces/${workspaceId}/time`;
  const [choices, initialTimer] = await loadProjectPage(() =>
    Promise.all([
      projectChoices(principal, workspaceId, "include"),
      getProjectTimer(principal, workspaceId),
    ]),
  );
  const projects = distinctNames(choices);
  const timer = {
    userId: principal.userId,
    workspaceId,
    owner,
    role: workspace.role,
    team: workspace.type === "TEAM",
    initial: initialTimer,
    projects: choices.flatMap(({ archived, name, color, icon }, i) =>
      archived ? [] : [{ ...projects[i]!, projectName: name, color, icon }],
    ),
  };
  const tabs = (
    <Tabs label="Time views">
      <a href={path} aria-current={showWeek ? undefined : "page"}>
        Sessions
      </a>
      {owner && (
        <a href={path + "?view=week"} aria-current={showWeek ? "page" : undefined}>
          Week
        </a>
      )}
    </Tabs>
  );
  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-6">
      <OverviewLink className="w-fit text-sm underline underline-offset-4">
        Back to overview
      </OverviewLink>
      <header className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Time overview</h1>

        {workspace.type === "TEAM" && (
          <p className="text-sm text-muted-foreground">
            {owner ? "All work in this Team." : "Only your own work."}
          </p>
        )}
      </header>
      {showWeek ? (
        <>
          <TimeTimer key={principal.userId + workspaceId + owner} {...timer} />
          {tabs}
          <Week
            principal={principal}
            workspaceId={workspaceId}
            path={path}
            filters={paramsForPage}
          />
        </>
      ) : (
        await loadProjectPage(async () => {
          const { preferences } = await getPageMe(principal);
          const { local } = localCalendar(new Date(), preferences.timezone);
          const today = local.toPlainDate().toString();
          const initial = parse(paramsForPage, today, owner);
          const first = await searchWorkHistory(
            principal,
            workspaceId,
            historyQuery(initial),
          ).catch((error) => {
            if (
              error instanceof ApiError &&
              ["UNAUTHENTICATED", "WORKSPACE_NOT_FOUND", "FORBIDDEN"].includes(error.code)
            )
              throw error;
            return null;
          });
          if (first && !matchesRole(first, owner)) throw new ApiError("FORBIDDEN");
          return (
            <Sessions
              key={principal.userId + workspaceId + owner}
              timer={timer}
              tabs={tabs}
              workspaceId={workspaceId}
              owner={owner}
              projects={projects}
              timeZone={first?.timeZone ?? local.timeZoneId}
              initial={initial}
              first={first}
            />
          );
        })
      )}
    </main>
  );
}

async function Week({
  principal,
  workspaceId,
  path,
  filters,
}: {
  principal: Awaited<ReturnType<typeof requirePageSession>>;
  workspaceId: string;
  path: string;
  filters: Awaited<TimeOverviewPageProps["searchParams"]>;
}) {
  const { date, projectCursor, entryCursor } = filters;
  const parsed = TimeSummaryQuery.safeParse({ date, projectCursor, entryCursor });
  const fallbackQuery: TimeSummaryQuery = { date: TimeSummaryQueryDate.safeParse(date).data };
  const { summary, query, notice } = await loadProjectPage(async () => {
    if (!parsed.success) {
      return {
        summary: await getTimeSummary(principal, workspaceId, fallbackQuery),
        query: fallbackQuery,
        notice:
          date !== undefined && !fallbackQuery.date
            ? "Enter a valid date in YYYY-MM-DD format."
            : "This page link is invalid. The first page is shown.",
      };
    }

    try {
      return {
        summary: await getTimeSummary(principal, workspaceId, parsed.data),
        query: parsed.data,
      };
    } catch (error) {
      if (
        !(error instanceof ApiError) ||
        error.code !== "VALIDATION_ERROR" ||
        !error.details?.some(({ code }) => code === "invalid_cursor")
      ) {
        throw error;
      }
      return {
        summary: await getTimeSummary(principal, workspaceId, fallbackQuery),
        query: fallbackQuery,
        notice: "This page link is out of date. The first page is shown.",
      };
    }
  });
  const { week, selectedDate, selectedDay, projects } = summary;
  const { entries } = selectedDay;

  return (
    <>
      <TimeEntryZone timeZone={summary.timeZone} supported={!summary.timeZoneFallback} />

      <section aria-labelledby="calendar-week" className="grid gap-3">
        <div>
          <h2 id="calendar-week" className="font-semibold">
            Week of {week.startDate}
          </h2>
          <p className="text-sm text-muted-foreground">
            Week total {duration(week.durationSeconds)}
          </p>
        </div>
        <nav aria-label="Calendar navigation" className="flex flex-wrap gap-2">
          {week.previousDate ? (
            <Link
              href={summaryHref(path, week.previousDate)}
              prefetch={false}
              className={buttonVariants({ variant: "outline" })}
            >
              Previous week
            </Link>
          ) : (
            <Button disabled variant="outline">
              Previous week
            </Button>
          )}
          {week.nextDate ? (
            <Link
              href={summaryHref(path, week.nextDate)}
              prefetch={false}
              className={buttonVariants({ variant: "outline" })}
            >
              Next week
            </Link>
          ) : (
            <Button disabled variant="outline">
              Next week
            </Button>
          )}
          <Link
            href={path + "?view=week"}
            prefetch={false}
            className={buttonVariants({ variant: "outline" })}
          >
            Today
          </Link>
        </nav>
        <form action={path} method="get" className="flex flex-wrap items-end gap-2">
          <div className="grid min-w-0 gap-1">
            <label htmlFor="summary-date" className="text-sm font-medium">
              Date
            </label>
            <Input
              key={selectedDate}
              id="summary-date"
              name="date"
              defaultValue={selectedDate}
              placeholder="YYYY-MM-DD"
              maxLength={13}
              required
              className="w-36"
            />
          </div>
          <Button type="submit" variant="outline">
            Go to date
          </Button>
        </form>
        {notice ? (
          <p role="status" className="text-sm">
            {notice}
          </p>
        ) : null}
        <nav aria-label="Dates in this week">
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-7">
            {week.days.map((day, index) => {
              const content = (
                <>
                  <span className="font-medium">{WEEKDAYS[index]}</span>
                  <span className="wrap-anywhere">{day.date}</span>
                  <span className="col-start-2 row-span-2 row-start-1 self-center text-right tabular-nums sm:col-auto sm:row-auto sm:text-left">
                    {duration(day.durationSeconds)}
                  </span>
                </>
              );
              const className =
                "grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-1 rounded-lg border border-border p-2 text-sm sm:grid-cols-1 sm:text-xs";
              return (
                <li key={day.date} className="min-w-0">
                  {TimeSummaryQueryDate.safeParse(day.date).success ? (
                    <Link
                      href={summaryHref(path, day.date)}
                      prefetch={false}
                      aria-current={day.date === selectedDate ? "date" : undefined}
                      className={`${className} hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring aria-[current=date]:border-primary aria-[current=date]:bg-muted`}
                    >
                      {content}
                    </Link>
                  ) : (
                    <span className={`${className} text-muted-foreground`}>{content}</span>
                  )}
                </li>
              );
            })}
          </ul>
        </nav>
      </section>
      <section aria-labelledby="timesheet-export" className="grid gap-2">
        <h2 id="timesheet-export" className="font-semibold">
          Timesheet export
        </h2>
        <TimesheetCsvForm action={`/api/v1/workspaces/${workspaceId}/timesheet.csv`} />
      </section>
      <section aria-labelledby="summary-earnings" className="grid gap-3">
        <h2 id="summary-earnings" className="font-semibold">
          Earnings
        </h2>
        <div className="grid gap-3 rounded-lg border border-border p-4 sm:grid-cols-2">
          <div className="grid min-w-0 content-start gap-2">
            <h3 className="text-sm font-semibold">Week</h3>
            <EarningsFigures total={week.earnings} />
          </div>
          <div className="grid min-w-0 content-start gap-2">
            <h3 className="text-sm font-semibold">Selected date</h3>
            <EarningsFigures total={selectedDay.earnings} />
          </div>
        </div>
      </section>
      <section aria-labelledby="summary-projects" className="grid gap-3">
        <h2 id="summary-projects" className="font-semibold">
          Project totals
        </h2>
        {projects.items.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {projects.items.map((project) => (
              <li key={project.projectId} className="grid gap-2 px-4 py-3">
                <ProjectName project={project} />
                <dl className="grid gap-3 text-sm sm:grid-cols-2">
                  <div className="min-w-0">
                    <dt className="font-medium">Week</dt>
                    <dd className="grid gap-2">
                      <p>Total time {duration(project.weekSeconds)}</p>
                      <EarningsFigures total={project.weekEarnings} />
                    </dd>
                  </div>
                  <div className="min-w-0">
                    <dt className="font-medium">Selected date</dt>
                    <dd className="grid gap-2">
                      <p>Total time {duration(project.daySeconds)}</p>
                      <EarningsFigures total={project.dayEarnings} />
                    </dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No saved time entries for this week.</p>
        )}
        <PageLinks
          label="Project totals pages"
          firstHref={
            query.projectCursor
              ? summaryHref(path, selectedDate, null, query.entryCursor)
              : undefined
          }
          nextHref={
            projects.nextCursor
              ? summaryHref(path, selectedDate, projects.nextCursor, query.entryCursor)
              : undefined
          }
        />
      </section>
      <section aria-labelledby="summary-entries" className="grid gap-3">
        <div>
          <h2 id="summary-entries" className="font-semibold">
            Entries for selected date
          </h2>
          <p className="text-sm text-muted-foreground">
            {selectedDate} · {duration(selectedDay.durationSeconds)}
          </p>
        </div>
        {entries.items.length ? (
          <ul className="divide-y divide-border rounded-lg border border-border">
            {entries.items.map((entry) => (
              <li key={entry.id}>
                <Link
                  href={`/app/workspaces/${workspaceId}/projects/${entry.projectId}/time-entries/${entry.id}?${new URLSearchParams({ overviewDate: selectedDate })}`}
                  prefetch={false}
                  className="grid gap-3 rounded-lg px-4 py-3 hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring"
                >
                  <ProjectName project={entry} />
                  <TimeEntryDetails entry={entry} timeZone={summary.timeZone} />
                  <p className="text-sm">
                    Counted on this date {duration(entry.contributionSeconds)}
                  </p>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No saved time entries for this date.</p>
        )}
        <PageLinks
          label="Time entry pages"
          firstHref={
            query.entryCursor ? summaryHref(path, selectedDate, query.projectCursor) : undefined
          }
          nextHref={
            entries.nextCursor
              ? summaryHref(path, selectedDate, query.projectCursor, entries.nextCursor)
              : undefined
          }
        />
      </section>
    </>
  );
}
