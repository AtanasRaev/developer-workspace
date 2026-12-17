import { ListTasksQuery } from "@devws/contracts";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { TaskForm } from "@/components/app/tasks/task-form";
import {
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  TASK_TYPE_LABELS,
} from "@/components/app/tasks/task-labels";
import { buttonVariants } from "@/components/ui/button";
import { requirePageSession } from "@/lib/page-session";
import { listTasks } from "@/modules/tasks";
import { loadProjectPage } from "../../page-data";

export const metadata: Metadata = { title: "Tasks · Developer Workspace" };

interface TaskListPageProps {
  params: Promise<{ workspaceId: string; projectId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function TaskListPage({ params, searchParams }: TaskListPageProps) {
  const principal = await requirePageSession();
  const [{ workspaceId, projectId }, { cursor }] = await Promise.all([params, searchParams]);
  const query = ListTasksQuery.safeParse({ cursor });
  if (!query.success) notFound();

  const { project, workspace, items, pagination } = await loadProjectPage(() =>
    listTasks(principal, workspaceId, projectId, query.data),
  );
  const projectPath = `/app/workspaces/${workspaceId}/projects/${projectId}`;
  const pagePath = `${projectPath}/tasks`;
  const apiPath = `/api/v1/workspaces/${workspaceId}/projects/${projectId}/tasks`;

  return (
    <main className="grid gap-6">
      <Link href={projectPath} className="w-fit text-sm underline underline-offset-4">
        Back to project
      </Link>
      <header className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight">Tasks</h1>
        <p className="text-sm wrap-anywhere text-muted-foreground">{project.name}</p>
      </header>
      {!items.length && !query.data.cursor && (
        <p className="text-sm text-muted-foreground">
          {project.archivedAt
            ? "No tasks. Go back to the project to open another list."
            : workspace.isOwner
              ? "No tasks. Add a task to plan your first change."
              : "No tasks. Ask the workspace owner to add a task."}
        </p>
      )}
      {project.archivedAt ? (
        <p className="text-sm text-muted-foreground">
          This project is archived. Tasks are read-only.
        </p>
      ) : workspace.isOwner ? (
        <section aria-labelledby="create-task" className="grid gap-3">
          <h2 id="create-task" tabIndex={-1} className="font-semibold">
            New task
          </h2>
          <TaskForm apiPath={apiPath} pagePath={pagePath} />
        </section>
      ) : null}
      {items.length > 0 ? (
        <ul aria-label="Tasks" className="divide-y divide-border rounded-lg border border-border">
          {items.map((task) => (
            <li key={task.id}>
              <Link
                href={`${pagePath}/${task.id}`}
                aria-labelledby={`task-title-${task.id}`}
                aria-describedby={`task-summary-${task.id}`}
                className="grid gap-1 rounded-lg px-4 py-3 text-sm hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring"
              >
                <span id={`task-title-${task.id}`} className="font-medium wrap-anywhere">
                  {task.title}
                </span>
                <span
                  id={`task-summary-${task.id}`}
                  className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground"
                >
                  <span>{TASK_TYPE_LABELS[task.type]}</span>
                  <span>{TASK_PRIORITY_LABELS[task.priority]}</span>
                  <span>{TASK_STATUS_LABELS[task.status]}</span>
                  {task.archivedAt ? <span>Archived</span> : null}
                  {workspace.type === "TEAM" ? (
                    <span className="wrap-anywhere">{task.assignee?.name ?? "Unassigned"}</span>
                  ) : null}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {query.data.cursor || pagination.nextCursor ? (
        <nav aria-label="Task pages" className="flex flex-wrap gap-2">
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
    </main>
  );
}
