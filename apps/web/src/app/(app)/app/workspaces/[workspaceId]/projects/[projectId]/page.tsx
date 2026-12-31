import { redirect } from "next/navigation";
import { ProjectHead } from "./project-head";
import type { Metadata } from "next";
import { ProjectTimer } from "@/components/app/time-entries/project-timer";
import { requirePageSession } from "@/lib/page-session";
import { getProjectTimer } from "@/modules/time-tracking/timer";
import { loadProjectPage } from "../page-data";
export const metadata: Metadata = { title: "Project · DevAxis" };
import { getProjectDetail } from "@/modules/projects";
interface ProjectPageProps {
  searchParams: Promise<{ cursor?: string | string[] }>;
  params: Promise<{ workspaceId: string; projectId: string }>;
}
export default async function ProjectPage({ params, searchParams }: ProjectPageProps) {
  const principal = await requirePageSession();
  const { workspaceId, projectId } = await params;
  const { project, workspace } = await loadProjectPage(() =>
    getProjectDetail(principal, workspaceId, projectId),
  );
  const { cursor } = await searchParams;
  if (workspace.isOwner && typeof cursor === "string") {
    redirect(
      `/app/workspaces/${workspaceId}/projects/${projectId}/settings?cursor=${encodeURIComponent(cursor)}`,
    );
  }
  const personal = workspace.type === "PERSONAL";
  const timer =
    !personal && project.archivedAt === null
      ? await loadProjectPage(() => getProjectTimer(principal, workspaceId))
      : undefined;
  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-6">
      <ProjectHead {...{ principal, project, workspace }} current="Overview" />
      {timer ? (
        <ProjectTimer
          workspaceId={workspaceId}
          projectId={project.id}
          archived={false}
          initial={timer}
          team
          canBill={workspace.isOwner}
        />
      ) : null}
    </main>
  );
}
