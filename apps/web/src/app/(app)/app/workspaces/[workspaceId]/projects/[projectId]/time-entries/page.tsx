import { attachmentList } from "@/modules/github-repositories/attachments";
import { CompletedTimerSessionQuery, ListTimeEntriesQuery } from "@devws/contracts";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CompletedTimerSessions } from "@/components/app/time-entries/completed-timer-sessions";
import { isSupportedTimeZone } from "@/components/app/time-entries/local-time";
import { ProjectTimer } from "@/components/app/time-entries/project-timer";
import { TimeEntryDetails, TimeEntryZone } from "@/components/app/time-entries/time-entry-details";
import { TimeEntryForm } from "@/components/app/time-entries/time-entry-form";
import { buttonVariants } from "@/components/ui/button";
import { requirePageSession } from "@/lib/page-session";
import { listCompletedTimerSessions } from "@/modules/github-repositories/completed-sessions";
import { getPageMe } from "@/modules/identity/me";
import { getProjectDetail } from "@/modules/projects";
import { listTimeEntries } from "@/modules/time-tracking";
import { getProjectTimer } from "@/modules/time-tracking/timer";
import { loadProjectPage } from "../../page-data";

export const metadata: Metadata = { title: "Time · DevAxis" };

interface TimeEntriesPageProps {
  params: Promise<{ workspaceId: string; projectId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function TimeEntriesPage({ params, searchParams }: TimeEntriesPageProps) {
  const principal = await requirePageSession();
  const [{ workspaceId, projectId }, { cursor, sessionCursor }] = await Promise.all([
    params,
    searchParams,
  ]);
  const query = ListTimeEntriesQuery.safeParse({ cursor });
  const sessionQuery = CompletedTimerSessionQuery.safeParse({ cursor: sessionCursor });
  if (!query.success || !sessionQuery.success) notFound();

  const { project, workspace } = await loadProjectPage(() =>
    getProjectDetail(principal, workspaceId, projectId),
  );
  const personal = workspace.type === "PERSONAL";
  const [{ items, pagination }, me, timer, sessions] = await loadProjectPage(() =>
    Promise.all([
      listTimeEntries(principal, workspaceId, projectId, query.data),
      getPageMe(principal),
      personal ? getProjectTimer(principal, workspaceId) : undefined,
      listCompletedTimerSessions(principal, workspaceId, projectId, sessionQuery.data),
    ]),
  );
  const attachments = await loadProjectPage(async () => {
    const lists = new Map<string, Awaited<ReturnType<typeof attachmentList>>>();
    // Keep the number of concurrent transactions small, even for a full session page.
    for (const { id } of sessions?.items ?? [])
      lists.set(id, await attachmentList(principal, { workspaceId, projectId, sessionId: id }));
    return lists;
  });
  const projectPath = `/app/workspaces/${workspaceId}/projects/${projectId}`;
  const pagePath = `${projectPath}/time-entries`;
  const apiBase = `/api/v1/workspaces/${workspaceId}/projects/${projectId}`;
  const apiPath = `${apiBase}/time-entries`;
  const supported = isSupportedTimeZone(me.preferences.timezone);
  const timeZone = supported ? me.preferences.timezone : "UTC";

  return (
    <main id="main-content" tabIndex={-1} className="grid gap-6">
      <Link href={projectPath} className="w-fit text-sm underline underline-offset-4">
        Back to project
      </Link>
      <header className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Time</h1>
        <p className="text-sm wrap-anywhere text-muted-foreground">{project.name}</p>
        <TimeEntryZone timeZone={timeZone} supported={supported} />
      </header>
      {!items.length && !query.data.cursor && (
        <p className="text-sm text-muted-foreground">
          {project.archivedAt
            ? "No time entries. Go back to the project to open another list."
            : timer
              ? "No time entries. Use the timer to record your work."
              : supported
                ? "No time entries. Add a time entry to record your work."
                : "No time entries. Open the project timer to record your work."}
        </p>
      )}
      {timer ? (
        <ProjectTimer
          workspaceId={workspaceId}
          projectId={project.id}
          archived={project.archivedAt !== null}
          initial={timer}
        />
      ) : null}
      {project.archivedAt ? (
        <p className="text-sm text-muted-foreground">
          This project is archived. Time entries are read-only.
        </p>
      ) : supported ? (
        <section aria-labelledby="create-time-entry" className="grid gap-3">
          <h2 id="create-time-entry" className="font-semibold">
            New time entry
          </h2>
          <TimeEntryForm key={timeZone} apiPath={apiPath} pagePath={pagePath} timeZone={timeZone} />
        </section>
      ) : null}
      {items.length > 0 ? (
        <ul
          aria-label="Time entries"
          className="divide-y divide-border rounded-lg border border-border"
        >
          {items.map((entry) => (
            <li key={entry.id}>
              <Link
                href={`${pagePath}/${entry.id}`}
                className="block rounded-lg px-4 py-3 hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring"
              >
                <TimeEntryDetails entry={entry} timeZone={timeZone} />
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {query.data.cursor || pagination.nextCursor ? (
        <nav aria-label="Time entry pages" className="flex flex-wrap gap-2">
          {query.data.cursor ? (
            <Link href={pagePath} className={buttonVariants({ variant: "outline" })}>
              First page
            </Link>
          ) : null}
          {pagination.nextCursor ? (
            <Link
              href={`${pagePath}?${new URLSearchParams({ cursor: pagination.nextCursor })}`}
              className={buttonVariants({ variant: "outline" })}
            >
              Next page
            </Link>
          ) : null}
        </nav>
      ) : null}
      {sessions ? (
        <CompletedTimerSessions
          items={sessions.items}
          timeZone={timeZone}
          apiBase={apiBase}
          pagePath={pagePath}
          cursors={{
            entries: query.data.cursor,
            sessions: sessionQuery.data.cursor,
            next: sessions.pagination.nextCursor,
          }}
          archived={project.archivedAt !== null}
          attachments={attachments}
          rights={sessions.rights}
        />
      ) : null}
    </main>
  );
}
