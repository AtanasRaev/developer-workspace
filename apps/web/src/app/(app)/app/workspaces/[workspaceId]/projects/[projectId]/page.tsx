import { redirect } from "next/navigation";
import { Overview } from "./overview/overview";
import { renderProjectHead, projectTasks } from "./project-head";
import type { Metadata } from "next";
import { requirePageSession } from "@/lib/page-session";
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
  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 grid-cols-1 gap-4">
      <Overview
        key={project.id}
        access={{
          workspaceId,
          userId: principal.userId,
          role: workspace.role,
          owner: workspace.isOwner,
        }}
        team={workspace.type === "TEAM"}
        workspaceName={workspace.name}
        project={{
          id: project.id,
          name: project.name,
          icon: project.icon,
          color: project.color,
          archivedAt: project.archivedAt,
        }}
        tasksPath={projectTasks({ workspace, project })}
      >
        {await renderProjectHead({ principal, project, workspace, current: "Overview" })}
      </Overview>
    </main>
  );
}
