import { ProjectMark } from "@/components/ui/project-mark";
import { TimeSummaryQuery } from "@devws/contracts";
import type { Metadata } from "next";
import Link from "next/link";
import {
  isSupportedTimeZone,
  timeFieldFromInstant,
} from "@/components/app/time-entries/local-time";
import { TimeEntryDetails, TimeEntryZone } from "@/components/app/time-entries/time-entry-details";
import { TimeEntryForm } from "@/components/app/time-entries/time-entry-form";
import { requirePageSession } from "@/lib/page-session";
import { getPageMe } from "@/modules/identity/me";
import { getProjectDetail } from "@/modules/projects";
import { getTimeEntry } from "@/modules/time-tracking";
import { loadProjectPage } from "../../../page-data";

export const metadata: Metadata = { title: "Time entry · DevAxis" };

interface TimeEntryPageProps {
  params: Promise<{ workspaceId: string; projectId: string; entryId: string }>;
  searchParams: Promise<{ overviewDate?: string | string[] }>;
}

export default async function TimeEntryPage({ params, searchParams }: TimeEntryPageProps) {
  const principal = await requirePageSession();
  const [{ workspaceId, projectId, entryId }, { overviewDate }] = await Promise.all([
    params,
    searchParams,
  ]);
  const returnDate = TimeSummaryQuery.shape.date.safeParse(overviewDate).data;
  const [{ project }, entry, me] = await loadProjectPage(() =>
    Promise.all([
      getProjectDetail(principal, workspaceId, projectId),
      getTimeEntry(principal, workspaceId, projectId, entryId),
      getPageMe(principal),
    ]),
  );
  const listPath = `/app/workspaces/${workspaceId}/projects/${projectId}/time-entries`;
  const pagePath = `${listPath}/${entryId}`;
  const apiPath = `/api/v1/workspaces/${workspaceId}/projects/${projectId}/time-entries/${entryId}`;
  const supported = isSupportedTimeZone(me.preferences.timezone);
  const timeZone = supported ? me.preferences.timezone : "UTC";

  return (
    <main id="main-content" tabIndex={-1} className="grid gap-6">
      <nav aria-label="Time navigation" className="flex flex-wrap gap-3 text-sm">
        <Link href={listPath} className="underline underline-offset-4">
          Back to time entries
        </Link>
        {returnDate ? (
          <Link
            href={`/app/workspaces/${workspaceId}/time?${new URLSearchParams({ date: returnDate })}`}
            prefetch={false}
            className="underline underline-offset-4"
          >
            Back to time overview
          </Link>
        ) : null}
      </nav>
      <header className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Time entry</h1>
        <p className="text-sm wrap-anywhere text-muted-foreground">
          <ProjectMark {...project} />
        </p>
        <TimeEntryZone timeZone={timeZone} supported={supported} />
      </header>
      <TimeEntryDetails entry={entry} timeZone={timeZone} />
      {project.archivedAt ? (
        <p className="text-sm text-muted-foreground">
          This project is archived. Time entries are read-only.
        </p>
      ) : supported ? (
        <section aria-labelledby="correct-time-entry" className="grid gap-3">
          <h2 id="correct-time-entry" className="font-semibold">
            Correct time entry
          </h2>
          <TimeEntryForm
            key={`${entry.id}/${entry.revision}/${timeZone}`}
            apiPath={apiPath}
            pagePath={pagePath}
            timeZone={timeZone}
            entry={{
              revision: entry.revision,
              billable: entry.billable,
              start: timeFieldFromInstant(entry.startsAt, timeZone),
              end: timeFieldFromInstant(entry.endsAt, timeZone),
            }}
          />
        </section>
      ) : null}
    </main>
  );
}
