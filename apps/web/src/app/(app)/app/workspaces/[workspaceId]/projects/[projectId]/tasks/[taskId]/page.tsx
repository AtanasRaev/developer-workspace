import { CheckOnHistory } from "@/components/app/work-history/work-page-access";
import { ProjectMark } from "@/components/ui/project-mark";
import { Icon } from "@/components/ui/icon";
import { address } from "@/components/app/task-directory/query";
import { Status } from "@/components/app/task-directory/results";
import { TaskDetails } from "@/components/app/tasks/task-details";
import type { Metadata } from "next";
import Link from "next/link";
import { ManualLinksSection } from "@/components/app/manual-links/manual-links-section";
import { Saved } from "@/components/app/github/saved";
import { Remove } from "@/components/app/github/remove";
import { attachmentPage } from "@/modules/github-repositories/attachments";
import { TASK_PRIORITY_LABELS, TASK_TYPE_LABELS } from "@/components/app/tasks/task-labels";
import { requirePageSession } from "@/lib/page-session";

import { pullRequestList } from "@/modules/manual-links";
import { getTask, listTeamTaskAssignees } from "@/modules/tasks";
import { loadProjectPage } from "../../../page-data";

export const metadata: Metadata = { title: "Task · DevAxis" };

const utcTime = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "UTC",
});

interface TaskPageProps {
  params: Promise<{ workspaceId: string; projectId: string; taskId: string }>;
}

export default async function TaskPage({ params }: TaskPageProps) {
  const principal = await requirePageSession();
  const { workspaceId, projectId, taskId } = await params;
  const { project, task, workspace } = await loadProjectPage(() =>
    getTask(principal, workspaceId, projectId, taskId),
  );
  const [links, attachments] = await loadProjectPage(() =>
    Promise.all([
      pullRequestList(principal, workspaceId, projectId, taskId),
      attachmentPage(principal, { workspaceId, projectId, taskId }),
    ]),
  );
  const assignees =
    workspace.type === "TEAM" && workspace.isOwner && !project.archivedAt && !task.archivedAt
      ? await loadProjectPage(() => listTeamTaskAssignees(principal, workspaceId))
      : null;
  const team = workspace.type === "TEAM";
  const active = !project.archivedAt && !task.archivedAt;
  const listPath = address({
    tab: !active ? "archived" : team ? "team" : "personal",
    team: team ? workspaceId : undefined,
    project: projectId,
    view: "list",
    sort: "updated",
  });
  const pagePath = `/app/workspaces/${workspaceId}/projects/${projectId}/tasks/${taskId}`;
  const apiPath = `/api/v1/workspaces/${workspaceId}/projects/${projectId}/tasks/${taskId}`;

  return (
    <main
      key={principal.userId + taskId}
      data-links
      id="main-content"
      tabIndex={-1}
      className="mx-auto grid w-full max-w-5xl min-w-0 gap-5 wrap-anywhere"
    >
      <CheckOnHistory
        access={{
          workspaceId,
          userId: principal.userId,
          role: workspace.role,
          owner: workspace.isOwner,
        }}
        projectId={projectId}
        archived={!!project.archivedAt}
      />
      <Link
        href={listPath}
        className="w-fit text-sm font-medium text-accent-foreground hover:underline"
      >
        <span aria-hidden="true">← </span>Back to tasks
      </Link>
      <header className="grid gap-2 text-sm">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 font-medium">
          <span className="flex min-w-0 items-center gap-2">
            <Icon name={team ? "team" : "person"} />
            {team ? workspace.name : "Personal"}
          </span>
          <ProjectMark {...project} />
          {task.archivedAt && <span className="rounded-md bg-muted px-2 py-1">Archived task</span>}
        </div>
        <p className="text-muted-foreground">
          {team
            ? `Shared with everyone in ${workspace.name}.`
            : "Private. Only you can see this task."}
        </p>
        {project.archivedAt && <p>This project is archived. Tasks are read-only.</p>}
      </header>
      <TaskDetails
        task={task}
        pagePath={pagePath}
        apiPath={apiPath}
        owner={workspace.isOwner}
        members={assignees}
        memberId={team && workspace.role === "MEMBER" ? principal.userId : undefined}
        projectArchived={!!project.archivedAt}
        summary={
          <div className="grid min-w-0 gap-5">
            <h1 data-heading tabIndex={-1} className="text-2xl font-semibold tracking-tight">
              {task.title}
            </h1>
            <dl className="grid gap-2 text-sm">
              <dt className="font-semibold">Description</dt>
              <dd className="leading-relaxed whitespace-pre-wrap">
                {task.description ?? "No description."}
              </dd>
            </dl>
          </div>
        }
        properties={
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-4 [&>dt]:text-muted-foreground">
            <dt>Type</dt>
            <dd className="flex items-center gap-2">
              <Icon
                name={task.type === "BUG" ? "bug" : "layers"}
                className="size-4 text-accent-foreground"
              />
              {TASK_TYPE_LABELS[task.type]}
            </dd>
            <dt>Priority</dt>
            <dd className={task.priority === "HIGH" ? "font-semibold text-destructive" : undefined}>
              {TASK_PRIORITY_LABELS[task.priority]}
            </dd>
            <dt>Status</dt>
            <dd>
              <Status value={task.status} />
            </dd>
            <dt>Created</dt>
            <dd>
              <time dateTime={task.createdAt}>{utcTime.format(new Date(task.createdAt))} UTC</time>
            </dd>
            <dt>Updated</dt>
            <dd>
              <time dateTime={task.updatedAt}>{utcTime.format(new Date(task.updatedAt))} UTC</time>
            </dd>
          </dl>
        }
      />
      <div className="grid min-w-0 gap-6 rounded-xl border bg-card p-5">
        {workspace.type === "PERSONAL" ? (
          <ManualLinksSection
            kind="pullRequest"
            links={links.data}
            archived={!active}
            taskArchived={!!task.archivedAt && !project.archivedAt}
            pagePath={pagePath}
            apiPath={`${apiPath}/pull-request-links`}
          />
        ) : (
          <section
            aria-labelledby="pulls"
            data-links
            className="grid min-w-0 gap-3 text-sm wrap-anywhere"
          >
            <h2 id="pulls" tabIndex={-1} className="font-semibold">
              Pull requests
            </h2>
            {!links.data.length && <p className="text-muted-foreground">No pull-request links.</p>}
            {links.data.map((link) => (
              <div key={link.id} className="grid gap-2">
                <a
                  className="underline"
                  target="_blank"
                  rel="noreferrer"
                  referrerPolicy="no-referrer"
                  href={link.url}
                >
                  {link.label || link.url}
                </a>
                {active && links.rights?.canRemove && (
                  <Remove
                    path={apiPath + "/pull-request-links/" + link.id}
                    label="Remove link"
                    description={link.label || link.url}
                    body={{ revision: link.revision }}
                    confirm
                  />
                )}
              </div>
            ))}
          </section>
        )}
        <Saved
          list={attachments}
          path={apiPath}
          github={`/app/workspaces/${workspaceId}/projects/${projectId}/github`}
          active={active}
        />
      </div>
    </main>
  );
}
