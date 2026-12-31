import { ProjectHead } from "../project-head";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { requirePageSession } from "@/lib/page-session";
import { listReceivedReports } from "@/modules/integrations/received-reports";
import { loadProjectPage } from "../../page-data";

export const metadata: Metadata = { title: "Received reports · DevAxis" };

interface ReceivedReportsPageProps {
  params: Promise<{ workspaceId: string; projectId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function ReceivedReportsPage({
  params,
  searchParams,
}: ReceivedReportsPageProps) {
  const principal = await requirePageSession();
  const [{ workspaceId, projectId }, { cursor }] = await Promise.all([params, searchParams]);
  if (Array.isArray(cursor)) notFound();
  const { project, workspace, items, nextCursor } = await loadProjectPage(() =>
    listReceivedReports(principal, workspaceId, projectId, cursor),
  );
  const projectPath = `/app/workspaces/${workspaceId}/projects/${project.id}`;
  const pagePath = `${projectPath}/reports`;

  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-4">
      <ProjectHead {...{ principal, project, workspace }} current="Reports" />
      <h2 className="text-lg font-semibold">Received reports</h2>
      {items.length > 0 ? (
        <ul
          aria-label="Received reports"
          className="min-w-0 divide-y divide-border rounded-xl border bg-card"
        >
          {items.map((report) => (
            <li
              key={report.id}
              className="grid min-w-0 gap-2 px-5 py-4 text-sm wrap-anywhere sm:grid-cols-2"
            >
              <h3 className="font-semibold">{report.title}</h3>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-muted-foreground">
                <dt>External ID</dt>
                <dd>{report.externalId}</dd>
                <dt>Status</dt>
                <dd>
                  <span className="rounded-md bg-accent px-2 py-1 text-xs font-medium text-accent-foreground">
                    {report.status}
                  </span>
                </dd>
                {report.taskId ? (
                  <>
                    <dt>{report.hasTaskNotification ? "Notification" : "Task"}</dt>
                    <dd>
                      {report.hasTaskNotification && "BUG task created. "}
                      <Link
                        href={`${projectPath}/tasks/${report.taskId}`}
                        className="underline underline-offset-4"
                      >
                        Open task
                        <span className="sr-only"> for {report.title}</span>
                      </Link>
                    </dd>
                  </>
                ) : null}
              </dl>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted-foreground">No reports on this page.</p>
      )}
      {cursor || nextCursor ? (
        <nav aria-label="Report pages" className="flex flex-wrap gap-2">
          {cursor ? (
            <Link href={pagePath} className={buttonVariants({ variant: "outline" })}>
              First page
            </Link>
          ) : null}
          {nextCursor ? (
            <Link
              href={`${pagePath}?${new URLSearchParams({ cursor: nextCursor })}`}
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
