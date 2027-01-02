import { renderProjectHead } from "../project-head";
import { ProjectSettings } from "./project-settings";
import { ListProjectRatesQuery, ProjectCurrency } from "@devws/contracts";
import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { requirePageSession } from "@/lib/page-session";
import { listClients } from "@/modules/clients";
import { getPageMe } from "@/modules/identity/me";
import { listRepositoryLinks } from "@/modules/manual-links";
import { getProjectDetail, listProjectRates } from "@/modules/projects";
import { listProjectTerminalTokens } from "@/modules/terminal-tokens";
import { loadProjectPage } from "../../page-data";

export const metadata: Metadata = { title: "Project settings · DevAxis" };

interface ProjectPageProps {
  params: Promise<{ workspaceId: string; projectId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function ProjectPage({ params, searchParams }: ProjectPageProps) {
  const principal = await requirePageSession();
  const [{ workspaceId, projectId }, { cursor }] = await Promise.all([params, searchParams]);
  const { project, workspace } = await loadProjectPage(() =>
    getProjectDetail(principal, workspaceId, projectId),
  );
  if (!workspace.isOwner) notFound();
  const query = ListProjectRatesQuery.safeParse({ cursor });
  if (!query.success) notFound();
  const personal = workspace.type === "PERSONAL";
  const pagePath = `/app/workspaces/${workspaceId}/projects/${projectId}/settings`;
  const { rates, currentRate, preferredCurrency, repositoryLinks, terminalTokens, clients } =
    await loadProjectPage(async () => {
      // Read the project revision first. If a rate changes during the page load, a write
      // using the earlier revision cannot overwrite that change.
      const [rates, currentRates, me, repositoryLinks, terminalTokens, clients] = await Promise.all(
        [
          listProjectRates(principal, workspaceId, projectId, query.data),
          query.data.cursor
            ? listProjectRates(principal, workspaceId, projectId, { limit: 1 })
            : undefined,
          project.archivedAt === null ? getPageMe(principal) : undefined,
          personal ? listRepositoryLinks(principal, workspaceId, projectId) : undefined,
          personal ? listProjectTerminalTokens(principal, workspaceId, projectId) : undefined,
          listClients(principal, workspaceId),
        ],
      );
      return {
        rates,
        currentRate: (currentRates ?? rates).items[0],
        preferredCurrency: ProjectCurrency.safeParse(me?.preferences.currency).data,
        repositoryLinks,
        terminalTokens,
        clients,
      };
    });
  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-6">
      <ProjectSettings
        key={principal.userId + pagePath + (query.data.cursor ?? "")}
        userId={principal.userId}
        initial={{ project, clients, currentRate, rates, repositoryLinks, terminalTokens }}
        cursor={query.data.cursor}
        {...{ workspaceId, preferredCurrency, pagePath }}
      >
        {await renderProjectHead({ principal, project, workspace, current: "Settings" })}
      </ProjectSettings>
    </main>
  );
}
