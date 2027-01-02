import { renderProjectHead } from "../project-head";
import { GITHUB_TEAM_SHARING } from "@devws/contracts";
import { Connection } from "@/components/app/github/connection";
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
      {await renderProjectHead({ principal, project, workspace, current: "GitHub" })}
      {workspace.isOwner && workspace.type === "PERSONAL" && (
        <a className="w-fit text-sm underline" href={"/app" + path + "/settings#repository-links"}>
          Repository links
        </a>
      )}
      <Connection
        workspaceId={workspaceId}
        projectId={projectId}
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
