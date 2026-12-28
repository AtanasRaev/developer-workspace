import { ProjectMark } from "@/components/ui/project-mark";
import { ArchiveForm } from "@/components/app/archive-form";
import type { Metadata } from "next";
import Link from "next/link";
import { ManualLinksSection } from "@/components/app/manual-links/manual-links-section";
import { Saved } from "@/components/app/github/saved";
import { Remove } from "@/components/app/github/remove";
import { attachmentPage } from "@/modules/github-repositories/attachments";
import { TaskAssignmentForm } from "@/components/app/tasks/task-assignment-form";
import { TaskForm } from "@/components/app/tasks/task-form";
import {
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  TASK_TYPE_LABELS,
} from "@/components/app/tasks/task-labels";
import { TaskStatusForm } from "@/components/app/tasks/task-status-form";
import { requirePageSession } from "@/lib/page-session";

import { pullRequestList } from "@/modules/manual-links";
import { getTask, listTeamTaskAssignees } from "@/modules/tasks";
import { loadProjectPage } from "../../../page-data";

export const metadata: Metadata = { title: "Task · DevAxis" };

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
  const canUpdateTeamStatus =
    workspace.type === "TEAM" &&
    !project.archivedAt &&
    !task.archivedAt &&
    workspace.role === "MEMBER" &&
    task.assignee?.userId === principal.userId;
  const listPath = `/app/workspaces/${workspaceId}/projects/${projectId}/tasks`;
  const pagePath = `${listPath}/${taskId}`;
  const apiPath = `/api/v1/workspaces/${workspaceId}/projects/${projectId}/tasks/${taskId}`;

  return (
    <main data-links id="main-content" tabIndex={-1} className="grid gap-6">
      <Link href={listPath} className="w-fit text-sm underline underline-offset-4">
        Back to tasks
      </Link>
      <header className="grid gap-1">
        <h1
          data-heading
          tabIndex={-1}
          className="text-2xl font-semibold tracking-tight wrap-anywhere"
        >
          {task.title}
        </h1>
        <p className="text-sm wrap-anywhere text-muted-foreground">
          <ProjectMark {...project} />
        </p>
      </header>
      {project.archivedAt ? (
        <p className="text-sm text-muted-foreground">
          This project is archived. Tasks are read-only.
        </p>
      ) : null}
      {task.archivedAt ? <p className="text-sm text-muted-foreground">Archived task</p> : null}
      <dl className="grid grid-cols-3 gap-3 text-sm">
        <div className="min-w-0 wrap-anywhere">
          <dt className="font-semibold">Type</dt>
          <dd>{TASK_TYPE_LABELS[task.type]}</dd>
        </div>
        <div className="min-w-0 wrap-anywhere">
          <dt className="font-semibold">Priority</dt>
          <dd>{TASK_PRIORITY_LABELS[task.priority]}</dd>
        </div>
        <div className="min-w-0 wrap-anywhere">
          <dt className="font-semibold">Status</dt>
          <dd>{TASK_STATUS_LABELS[task.status]}</dd>
        </div>
        <div className="col-span-3 grid min-w-0 gap-1">
          <dt className="font-semibold">Description</dt>
          <dd className="wrap-anywhere whitespace-pre-wrap">
            {task.description ?? "No description."}
          </dd>
        </div>
      </dl>
      {canUpdateTeamStatus ? (
        <TaskStatusForm
          key={`${task.id}/${task.revision}`}
          apiPath={`${apiPath}/status`}
          pagePath={pagePath}
          revision={task.revision}
          currentStatus={task.status}
        />
      ) : null}
      {workspace.type === "TEAM" ? (
        <section aria-labelledby="task-assignment" className="grid gap-3">
          <h2 id="task-assignment" className="font-semibold">
            Assignee
          </h2>
          <p className="text-sm wrap-anywhere">{task.assignee?.name ?? "Unassigned"}</p>
          {task.completedAssignees ? (
            <p className="text-sm wrap-anywhere">
              Previous assignees on completed work:{" "}
              {task.completedAssignees.map(({ name }) => name).join(", ")}
            </p>
          ) : null}
          {assignees ? (
            <TaskAssignmentForm
              key={task.assignee?.userId ?? "unassigned"}
              apiPath={`${apiPath}/assignee`}
              pagePath={pagePath}
              assignee={task.assignee ?? null}
              members={assignees}
            />
          ) : null}
        </section>
      ) : null}
      {workspace.type === "PERSONAL" ? (
        <ManualLinksSection
          kind="pullRequest"
          links={links.data}
          archived={project.archivedAt !== null}
          pagePath={pagePath}
          apiPath={`${apiPath}/pull-request-links`}
        />
      ) : links.data.length ? (
        <section className="grid gap-3 text-sm wrap-anywhere">
          <h2 tabIndex={-1} className="font-semibold">
            Pull requests
          </h2>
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
              {links.rights?.canRemove && (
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
      ) : null}
      <Saved
        list={attachments}
        path={apiPath}
        github={`/app/workspaces/${workspaceId}/projects/${projectId}/github`}
        active={!project.archivedAt}
      />
      {workspace.isOwner && !project.archivedAt && !task.archivedAt ? (
        <section aria-labelledby="edit-task" className="grid gap-3">
          <h2 id="edit-task" className="font-semibold">
            Edit task
          </h2>
          <TaskForm
            key={`${task.id}/${task.revision}`}
            apiPath={apiPath}
            pagePath={pagePath}
            task={task}
          />
        </section>
      ) : null}
      {workspace.isOwner && !project.archivedAt ? (
        <ArchiveForm
          key={task.revision}
          resource="task"
          apiPath={apiPath}
          pagePath={pagePath}
          revision={task.revision}
          archived={Boolean(task.archivedAt)}
        />
      ) : null}
    </main>
  );
}
