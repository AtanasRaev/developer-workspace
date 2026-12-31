import { ProjectHead } from "../project-head";
import { ProjectSettings } from "./project-settings";
import { ListProjectRatesQuery, ProjectCurrency, type ProjectRateItem } from "@devws/contracts";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { buttonVariants } from "@/components/ui/button";
import { requirePageSession } from "@/lib/page-session";
import { listClients } from "@/modules/clients";
import { getPageMe } from "@/modules/identity/me";
import { listRepositoryLinks } from "@/modules/manual-links";
import { getProjectDetail, listProjectRates } from "@/modules/projects";
import { listProjectTerminalTokens } from "@/modules/terminal-tokens";
import { loadProjectPage } from "../../page-data";

export const metadata: Metadata = { title: "Project settings · DevAxis" };

const RATE_TIME = new Intl.DateTimeFormat("en", {
  dateStyle: "medium",
  timeStyle: "medium",
  timeZone: "UTC",
});

interface ProjectPageProps {
  params: Promise<{ workspaceId: string; projectId: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}

function RateAmount({ amount, currency }: Pick<ProjectRateItem, "amount" | "currency">) {
  return (
    <span className="font-medium tabular-nums">
      {amount} {currency}
    </span>
  );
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
      <ProjectHead {...{ principal, project, workspace, clients }} current="Settings" />
      <ProjectSettings
        key={principal.userId + project.id}
        userId={principal.userId}
        {...{
          workspaceId,
          project,
          clients,
          currentRate,
          preferredCurrency,
          repositoryLinks,
          terminalTokens,
          pagePath,
        }}
      >
        <section aria-labelledby="rate-history" className="grid gap-3">
          <h2 id="rate-history" className="font-semibold">
            Rate history
          </h2>
          {rates.items.length > 0 ? (
            <ul
              aria-label="Rate history"
              className="divide-y divide-border rounded-lg border border-border"
            >
              {rates.items.map((rate) => (
                <li
                  key={rate.revision}
                  className="flex flex-wrap justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm"
                >
                  <RateAmount amount={rate.amount} currency={rate.currency} />
                  <time dateTime={rate.effectiveAt} className="text-muted-foreground">
                    {RATE_TIME.format(new Date(rate.effectiveAt))} UTC
                  </time>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-muted-foreground">No rate history.</p>
          )}
          {query.data.cursor || rates.pagination.nextCursor ? (
            <nav aria-label="Rate history pages" className="flex flex-wrap gap-2">
              {query.data.cursor ? (
                <a href={pagePath} className={buttonVariants({ variant: "outline" })}>
                  Latest rates
                </a>
              ) : null}
              {rates.pagination.nextCursor ? (
                <a
                  href={`${pagePath}?${new URLSearchParams({ cursor: rates.pagination.nextCursor })}`}
                  className={buttonVariants({ variant: "outline" })}
                >
                  Earlier rates
                </a>
              ) : null}
            </nav>
          ) : null}
        </section>
      </ProjectSettings>
    </main>
  );
}
