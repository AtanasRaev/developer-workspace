import { GITHUB_TEAM_SHARING } from "@devws/contracts";
import Link from "next/link";
import { Connection } from "@/components/app/github/connection";
import { ProjectMark } from "@/components/ui/project-mark";
import { requirePageSession } from "@/lib/page-session";
import { getProjectDetail } from "@/modules/projects";
import { loadProjectPage } from "../../page-data";

export const metadata = { title: "GitHub · DevAxis" };
export default async function GitHubPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string; projectId: string }>;
  searchParams: Promise<{ github?: string | string[] }>;
}) {
  const principal = await requirePageSession();
  const [{ workspaceId, projectId }, { github }] = await Promise.all([params, searchParams]);
  const { project, workspace } = await loadProjectPage(() =>
    getProjectDetail(principal, workspaceId, projectId),
  );
  const path = `/workspaces/${workspaceId}/projects/${projectId}`;
  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-5">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">GitHub</h1>
        <Link
          href={"/app" + path}
          prefetch={false}
          className="min-w-0 text-sm wrap-anywhere hover:underline"
          aria-label={"Back to project " + project.name}
        >
          <ProjectMark
            id={project.id}
            name={project.name}
            color={project.color}
            icon={project.icon}
          />
        </Link>
      </header>
      <Connection
        key={path}
        api={"/api/v1" + path}
        owner={workspace.isOwner}
        archived={!!project.archivedAt}
        userId={principal.userId}
        sharing={workspace.type === "TEAM" && workspace.isOwner ? GITHUB_TEAM_SHARING : undefined}
        callback={
          typeof github === "string" && ["choose", "install_required", "failed"].includes(github)
            ? github
            : undefined
        }
      />
    </main>
  );
}
