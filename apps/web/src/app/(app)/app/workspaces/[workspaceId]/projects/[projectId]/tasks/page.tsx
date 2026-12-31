import { ListTasksQuery } from "@devws/contracts";
import { notFound, redirect } from "next/navigation";
import { requirePageSession } from "@/lib/page-session";
import { getProjectDetail } from "@/modules/projects";
import { loadProjectPage } from "../../page-data";
import { projectTasks } from "../project-head";

interface TaskListPageProps {
  params: Promise<{ workspaceId: string; projectId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function TaskListPage({ params, searchParams }: TaskListPageProps) {
  const principal = await requirePageSession();
  const [{ workspaceId, projectId }, { cursor }] = await Promise.all([params, searchParams]);
  const query = ListTasksQuery.safeParse({ cursor });
  if (!query.success) notFound();

  const detail = await loadProjectPage(() => getProjectDetail(principal, workspaceId, projectId));
  redirect(projectTasks(detail));
}
