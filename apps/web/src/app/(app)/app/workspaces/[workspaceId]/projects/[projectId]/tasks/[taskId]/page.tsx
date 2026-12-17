import { ArchiveForm } from "@/components/app/archive-form";
import type { Metadata } from "next";
import Link from "next/link";
import { ManualLinksSection } from "@/components/app/manual-links/manual-links-section";
import { ConnectedPullRequestPicker } from "@/components/app/projects/connected-pull-request-picker";
import { TaskAssignmentForm } from "@/components/app/tasks/task-assignment-form";
import { TaskForm } from "@/components/app/tasks/task-form";
import {
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  TASK_TYPE_LABELS,
} from "@/components/app/tasks/task-labels";
import { TaskStatusForm } from "@/components/app/tasks/task-status-form";
import { requirePageSession } from "@/lib/page-session";
import { readGitHubRepository } from "@/modules/github-repositories";
import { listPullRequestLinks } from "@/modules/manual-links";
import { getTask, listTeamTaskAssignees } from "@/modules/tasks";
import { loadProjectPage } from "../../../page-data";

export const metadata: Metadata = { title: "Task · Developer Workspace" };

interface TaskPageProps {
  params: Promise<{ workspaceId: string; projectId: string; taskId: string }>;
}

export default async function TaskPage({ params }: TaskPageProps) {
  const principal = await requirePageSession();
  const { workspaceId, projectId, taskId } = await params;
  const { project, task, workspace } = await loadProjectPage(() =>
    getTask(principal, workspaceId, projectId, taskId),
  );
  const [pullRequestLinks, repository] =
    workspace.type === "PERSONAL"
      ? await loadProjectPage(() =>
          Promise.all([
            listPullRequestLinks(principal, workspaceId, projectId, taskId),
            readGitHubRepository(principal, workspaceId, projectId),
          ]),
        )
      : [];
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
    <main id="main-content" tabIndex={-1} className="grid gap-6">
      <Link href={listPath} className="w-fit text-sm underline underline-offset-4">
        Back to tasks
      </Link>
      <header className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">{task.title}</h1>
        <p className="text-sm wrap-anywhere text-muted-foreground">{project.name}</p>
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
      {pullRequestLinks ? (
        <ManualLinksSection
          kind="pullRequest"
          links={pullRequestLinks}
          archived={project.archivedAt !== null}
          pagePath={pagePath}
          apiPath={`${apiPath}/pull-request-links`}
        />
      ) : null}
      {pullRequestLinks && repository?.canVerify && repository.status === "verified" ? (
        <ConnectedPullRequestPicker
          target="task"
          repositoryPath={`/api/v1/workspaces/${workspaceId}/projects/${projectId}/github-repository`}
          savePath={`${apiPath}/pull-request-links/from-github`}
          revision={repository.revision}
          savedUrls={pullRequestLinks.map((link) => link.url)}
        />
      ) : null}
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
      {workspace.type === "TEAM" && workspace.isOwner && !project.archivedAt ? (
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
