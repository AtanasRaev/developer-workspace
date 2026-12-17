import { ListProjectsQuery } from "@devws/contracts";
import { TASK_STATUSES } from "@devws/contracts/task-values";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { OverviewLink } from "@/components/app/overview-link";
import { CreateProjectForm } from "@/components/app/projects/create-project-form";
import { TASK_STATUS_LABELS } from "@/components/app/tasks/task-labels";
import { buttonVariants } from "@/components/ui/button";
import { requirePageSession } from "@/lib/page-session";
import { listProjects } from "@/modules/projects";
import { loadProjectPage } from "./page-data";

export const metadata: Metadata = { title: "Projects · Developer Workspace" };

interface ProjectListPageProps {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function ProjectListPage({ params, searchParams }: ProjectListPageProps) {
  const principal = await requirePageSession();
  const [{ workspaceId }, { archived, cursor }] = await Promise.all([params, searchParams]);
  const query = ListProjectsQuery.safeParse({ archived, cursor });
  if (!query.success) notFound();

  const { items, pagination, workspace } = await loadProjectPage(() =>
    listProjects(principal, workspaceId, query.data),
  );
  const isArchived = query.data.archived === true;
  const path = `/app/workspaces/${workspaceId}/projects`;
  const listPath = isArchived ? `${path}?archived=true` : path;
  const nextParams = new URLSearchParams();
  if (isArchived) nextParams.set("archived", "true");
  if (pagination.nextCursor) nextParams.set("cursor", pagination.nextCursor);

  return (
    <main id="main-content" tabIndex={-1} className="grid gap-6">
      <OverviewLink className="w-fit text-sm underline underline-offset-4">
        Back to overview
      </OverviewLink>
      <h1 className="text-2xl font-semibold tracking-tight">Projects</h1>
      {workspace.type === "TEAM" ? (
        <p className="text-sm wrap-anywhere text-muted-foreground">{workspace.name}</p>
      ) : null}
      <nav aria-label="Project lists" className="flex flex-wrap gap-2">
        <Link
          href={path}
          aria-current={isArchived ? undefined : "page"}
          className={buttonVariants({ variant: isArchived ? "outline" : "default" })}
        >
          Active projects
        </Link>
        <Link
          href={`${path}?archived=true`}
          aria-current={isArchived ? "page" : undefined}
          className={buttonVariants({ variant: isArchived ? "default" : "outline" })}
        >
          Archived projects
        </Link>
        {workspace.isOwner ? (
          <Link
            href={`/app/workspaces/${workspaceId}/clients`}
            className={buttonVariants({ variant: "outline" })}
          >
            Clients
          </Link>
        ) : null}
      </nav>
      {!items.length && !query.data.cursor && (
        <p className="text-sm text-muted-foreground">
          {isArchived ? (
            <>
              No archived projects. Open{" "}
              <Link href={path} className="underline">
                Active projects
              </Link>{" "}
              to work on a project.
            </>
          ) : workspace.isOwner ? (
            "No active projects. Create a project to add tasks and track time."
          ) : (
            "No active projects. Ask the workspace owner to create a project."
          )}
        </p>
      )}
      {!isArchived && workspace.isOwner ? (
        <CreateProjectForm pagePath={path} workspaceId={workspaceId} />
      ) : null}
      {items.length > 0 ? (
        <ul
          aria-label="Projects"
          className="divide-y divide-border rounded-lg border border-border"
        >
          {items.map(({ taskStatusCounts, ...project }) => (
            <li key={project.id}>
              <Link
                href={`${path}/${project.id}`}
                className="block rounded-lg px-4 py-3 text-sm font-medium wrap-anywhere hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring"
              >
                {project.name}
              </Link>
              {taskStatusCounts ? (
                <dl className="flex flex-wrap gap-x-4 gap-y-1 px-4 pb-3 text-sm text-muted-foreground">
                  {TASK_STATUSES.map((status) => (
                    <div className="flex gap-1" key={status}>
                      <dt>{TASK_STATUS_LABELS[status]}</dt>
                      <dd className="font-medium text-foreground tabular-nums">
                        {taskStatusCounts[status]}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {query.data.cursor || pagination.nextCursor ? (
        <nav aria-label="Project pages" className="flex flex-wrap gap-2">
          {query.data.cursor ? (
            <Link href={listPath} className={buttonVariants({ variant: "outline" })}>
              First page
            </Link>
          ) : null}
          {pagination.nextCursor ? (
            <Link
              href={`${path}?${nextParams.toString()}`}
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
