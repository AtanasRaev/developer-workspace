import { CheckOnHistory, WorkPageAccess } from "@/components/app/work-history/work-page-access";
import { ProjectMark } from "@/components/ui/project-mark";
import { TimeSummaryQuery } from "@devws/contracts";
import type { Metadata } from "next";
import {
  isSupportedTimeZone,
  timeFieldFromInstant,
} from "@/components/app/time-entries/local-time";
import { TimeEntryDetails, TimeEntryZone } from "@/components/app/time-entries/time-entry-details";
import { TimeEntryForm } from "@/components/app/time-entries/time-entry-form";
import { requirePageSession } from "@/lib/page-session";
import { getPageMe } from "@/modules/identity/me";
import { getProjectDetail } from "@/modules/projects";
import { ApiError } from "@/lib/api/errors";
import { getTask } from "@/modules/tasks";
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
  const [{ project, workspace }, entry, me] = await loadProjectPage(() =>
    Promise.all([
      getProjectDetail(principal, workspaceId, projectId),
      getTimeEntry(principal, workspaceId, projectId, entryId),
      getPageMe(principal),
    ]),
  );
  const task = entry.taskId
    ? await loadProjectPage(() =>
        getTask(principal, workspaceId, projectId, entry.taskId!)
          .then(({ task }) => task)
          .catch((error) => {
            if (error instanceof ApiError && error.code === "NOT_FOUND") return null;
            throw error;
          }),
      )
    : null;
  const projectPath = `/app/workspaces/${workspaceId}/projects/${projectId}`;
  const listPath = projectPath + "/time-entries";
  const pagePath = `${listPath}/${entryId}`;
  const access = { workspaceId, userId: principal.userId, role: workspace.role, owner: true };
  const supported = isSupportedTimeZone(me.preferences.timezone);
  const timeZone = supported ? me.preferences.timezone : "UTC";

  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-6 wrap-anywhere">
      <CheckOnHistory access={access} projectId={projectId} archived={!!project.archivedAt} />
      {(project.archivedAt || !supported) && <WorkPageAccess access={access} />}
      <nav aria-label="Time navigation" className="flex flex-wrap gap-3 text-sm">
        <a href={listPath} className="underline underline-offset-4">
          Back to time entries
        </a>
        {returnDate ? (
          <a
            href={`/app/workspaces/${workspaceId}/time?${new URLSearchParams({ date: returnDate })}`}

            className="underline underline-offset-4"
          >
            Back to time overview
          </a>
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
      {entry.sessionId ? (
        <p className="text-sm">
          Task and description belong to the work session.{" "}
          <a className="underline" href={projectPath + "/sessions/" + entry.sessionId}>
            Open work session
          </a>
        </p>
      ) : (
        <dl className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
          <div>
            <dt className="font-semibold">Task</dt>
            <dd>
              {task ? (
                <>
                  <a className="underline" href={projectPath + "/tasks/" + task.id}>
                    {task.title}
                  </a>
                  {task.archivedAt && " (archived)"}
                </>
              ) : entry.taskId ? (
                "Task unavailable"
              ) : (
                "No task"
              )}
            </dd>
          </div>
          <div>
            <dt className="font-semibold">Description</dt>
            <dd>{entry.description ?? "No description"}</dd>
          </div>
        </dl>
      )}
      {entry.invoice && (
        <p className="text-sm">
          <a className="underline" href={projectPath + "/invoices/" + entry.invoice.id}>
            {entry.invoice.state === "draft" ? "Draft invoice" : "Invoice " + entry.invoice.number}
            {entry.invoice.changed && " · Changed"}
          </a>
        </p>
      )}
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
            access={access}
            initialProject={project.id}
            pagePath={pagePath}
            timeZone={timeZone}
            entry={{
              id: entry.id,
              sessionId: entry.sessionId,
              task: entry.taskId
                ? { id: entry.taskId, title: task?.title ?? "Task unavailable" }
                : null,
              description: entry.description,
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
