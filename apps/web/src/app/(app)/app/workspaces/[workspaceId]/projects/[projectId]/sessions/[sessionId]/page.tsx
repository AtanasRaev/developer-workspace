import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ProjectMark } from "@/components/ui/project-mark";
import { Icon } from "@/components/ui/icon";
import { SessionLinks } from "@/components/app/time-entries/completed-timer-sessions";
import { isSupportedTimeZone } from "@/components/app/time-entries/local-time";
import { toLocalTime } from "@/components/app/time-entries/to-local-time";
import { address, parse, type Params } from "@/components/app/work-history/query";
import { SessionDetails } from "@/components/app/work-history/session-details";
import { SessionTimeline } from "@/components/app/work-history/session-timeline";
import { requirePageSession } from "@/lib/page-session";
import { listCompletedTimerSessions } from "@/modules/github-repositories/completed-sessions";
import { attachmentPage } from "@/modules/github-repositories/attachments";
import { getPageMe } from "@/modules/identity/me";
import { getProjectDetail } from "@/modules/projects";
import { getCompletedTimerSession } from "@/modules/time-tracking/completed-session";
import { loadProjectPage } from "../../../page-data";

export const metadata: Metadata = { title: "Work session · DevAxis" };

type Scope = { workspaceId: string; projectId: string; sessionId: string };

// Only the project list supplies the saved pull request and its current rights.
async function savedLink(
  principal: Awaited<ReturnType<typeof requirePageSession>>,
  { workspaceId, projectId, sessionId }: Scope,
) {
  let cursor: string | undefined;
  do {
    const page = await listCompletedTimerSessions(principal, workspaceId, projectId, { cursor });
    const item = page.items.find((row) => row.id === sessionId);
    if (item) return { item, rights: page.rights };
    cursor = page.pagination.nextCursor ?? undefined;
  } while (cursor);
  notFound();
}

export default async function SessionPage({
  params,
  searchParams,
}: {
  params: Promise<Scope>;
  searchParams: Promise<Params>;
}) {
  const principal = await requirePageSession();
  const { workspaceId, projectId, sessionId } = await params;
  const session = await loadProjectPage(() =>
    getCompletedTimerSession(principal, workspaceId, projectId, sessionId),
  );
  const scope = { workspaceId, projectId, sessionId: session.id };
  const [{ project, workspace }, me, link, attachments, filters] = await loadProjectPage(() =>
    Promise.all([
      getProjectDetail(principal, workspaceId, projectId),
      getPageMe(principal),
      savedLink(principal, scope),
      attachmentPage(principal, scope),
      searchParams,
    ]),
  );
  const team = workspace.type === "TEAM";
  const archived = !!project.archivedAt;
  const supported = isSupportedTimeZone(me.preferences.timezone);
  const zone = supported ? me.preferences.timezone : "UTC";
  const timePath = "/app/workspaces/" + workspaceId + "/time";
  const projectPath = "/app/workspaces/" + workspaceId + "/projects/" + projectId;
  const apiBase = "/api/v1/workspaces/" + workspaceId + "/projects/" + projectId;
  const back = Object.keys(filters).length
    ? address(
        timePath,
        parse(filters, toLocalTime(session.stoppedAt, zone).value.slice(0, 10), workspace.isOwner),
      )
    : timePath;
  return (
    <main
      key={principal.userId + session.id + workspace.role}
      id="main-content"
      tabIndex={-1}
      className="mx-auto grid w-full max-w-5xl min-w-0 gap-5 wrap-anywhere"
    >
      <Link
        href={back}
        className="w-fit text-sm font-medium text-accent-foreground hover:underline"
      >
        <span aria-hidden="true">← </span>Back to Time
      </Link>
      <header className="grid gap-3 text-sm">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 font-medium">
          <span className="flex min-w-0 items-center gap-2">
            <Icon name={team ? "team" : "person"} />
            {team ? workspace.name : "Personal"}
          </span>
          <Link className="min-w-0 text-accent-foreground hover:underline" href={projectPath}>
            <ProjectMark {...session.project} />
          </Link>
        </div>
        <h1 className="text-2xl font-semibold tracking-tight">Completed timer session</h1>
        {archived ? (
          <p>This project is archived. Sessions are read-only.</p>
        ) : (
          session.canEditDetails === false && (
            <p>Recorded by another member. Only that person can change the task or description.</p>
          )
        )}
      </header>
      <SessionDetails
        access={{
          workspaceId,
          owner: workspace.isOwner,
          role: workspace.role,
          userId: principal.userId,
        }}
        team={team}
        editable={!archived && session.canEditDetails === true}
        apiPath={apiBase + "/completed-timer-sessions/" + session.id}
        projectId={projectId}
        saved={{
          id: session.id,
          revision: session.revision,
          task: session.task,
          description: session.description,
        }}
      >
        <dl className="grid min-w-0 gap-4 sm:grid-cols-2">
          <div className="grid min-w-0 content-start gap-1">
            <dt className="text-muted-foreground">Task</dt>
            <dd className="font-medium">
              {session.task ? (
                <>
                  <Link
                    className="text-accent-foreground underline underline-offset-4"
                    href={projectPath + "/tasks/" + session.task.id}
                  >
                    {session.task.title}
                  </Link>
                  {session.task.archived && " (archived)"}
                </>
              ) : (
                "No task"
              )}
            </dd>
          </div>
          <div className="grid min-w-0 content-start gap-1">
            <dt className="text-muted-foreground">Description</dt>
            <dd className="whitespace-pre-wrap">{session.description ?? "No description"}</dd>
          </div>
        </dl>
      </SessionDetails>
      <SessionTimeline
        session={session}
        zone={zone}
        supported={supported}
        projectPath={projectPath}
        owner={workspace.isOwner}
        archived={archived}
      />
      <section data-links className="grid min-w-0 gap-2 rounded-xl border bg-card p-4 text-sm">
        <h2 className="text-base font-semibold" tabIndex={-1}>
          GitHub
        </h2>
        <SessionLinks
          {...link}
          timeZone={zone}
          apiBase={apiBase}
          projectPath={projectPath}
          archived={archived}
          attachments={attachments}
        />
      </section>
    </main>
  );
}
