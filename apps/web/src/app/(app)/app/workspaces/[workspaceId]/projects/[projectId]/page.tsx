import { ProjectMark } from "@/components/ui/project-mark";
import { ListProjectRatesQuery, ProjectCurrency, type ProjectRateItem } from "@devws/contracts";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ManualLinksSection } from "@/components/app/manual-links/manual-links-section";
import { ArchiveForm } from "@/components/app/archive-form";
import { EditProjectForms } from "@/components/app/projects/edit-project-forms";
import { status } from "@/components/app/github/status";
import { ProjectTimer } from "@/components/app/time-entries/project-timer";
import { TerminalTokens } from "@/components/app/projects/terminal-tokens";
import { buttonVariants } from "@/components/ui/button";
import { requirePageSession } from "@/lib/page-session";
import { listClients } from "@/modules/clients";
import { readGitHubRepository } from "@/modules/github-repositories";
import { getPageMe } from "@/modules/identity/me";
import { listRepositoryLinks } from "@/modules/manual-links";
import { getProjectDetail, listProjectRates } from "@/modules/projects";
import { getProjectTimer } from "@/modules/time-tracking/timer";
import { listProjectTerminalTokens } from "@/modules/terminal-tokens";
import { loadProjectPage } from "../page-data";

export const metadata: Metadata = { title: "Project · DevAxis" };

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
  const githubRepository = await loadProjectPage(() =>
    readGitHubRepository(principal, workspaceId, projectId),
  );
  const listPath = `/app/workspaces/${workspaceId}/projects`;
  const backPath = project.archivedAt ? `${listPath}?archived=true` : listPath;
  const query = ListProjectRatesQuery.safeParse({ cursor });
  if (!query.success && workspace.isOwner) notFound();
  const personal = workspace.type === "PERSONAL";
  const pagePath = `${listPath}/${projectId}`;
  const timer =
    !personal && project.archivedAt === null
      ? await loadProjectPage(() => getProjectTimer(principal, workspaceId))
      : undefined;
  const { rates, currentRate, preferredCurrency, repositoryLinks, terminalTokens, clients } =
    workspace.isOwner && query.success
      ? await loadProjectPage(async () => {
          // Read the project revision first. If a rate changes during the page load, a write
          // using the earlier revision cannot overwrite that change.
          const [rates, currentRates, me, repositoryLinks, terminalTokens, clients] =
            await Promise.all([
              listProjectRates(principal, workspaceId, projectId, query.data),
              query.data.cursor
                ? listProjectRates(principal, workspaceId, projectId, { limit: 1 })
                : undefined,
              project.archivedAt === null ? getPageMe(principal) : undefined,
              personal ? listRepositoryLinks(principal, workspaceId, projectId) : undefined,
              personal ? listProjectTerminalTokens(principal, workspaceId, projectId) : undefined,
              project.archivedAt === null ? listClients(principal, workspaceId) : undefined,
            ]);
          return {
            rates,
            currentRate: (currentRates ?? rates).items[0],
            preferredCurrency: ProjectCurrency.safeParse(me?.preferences.currency).data,
            repositoryLinks,
            terminalTokens,
            clients,
          };
        })
      : {};

  return (
    <main id="main-content" tabIndex={-1} className="grid gap-6">
      <Link href={backPath} className="w-fit text-sm underline underline-offset-4">
        Back to projects
      </Link>
      <header className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">
          <ProjectMark
            id={project.id}
            name={project.name}
            color={project.color}
            icon={project.icon}
          />
        </h1>
        {!personal ? (
          <p className="text-sm wrap-anywhere text-muted-foreground">{workspace.name}</p>
        ) : null}
        {project.archivedAt ? <p className="text-sm text-muted-foreground">Archived</p> : null}
        <div className="flex flex-wrap items-center gap-2 text-sm wrap-anywhere">
          <Link
            prefetch={false}
            href={pagePath + "/github"}
            className="font-semibold text-accent-foreground underline underline-offset-4"
          >
            GitHub
          </Link>
          <bdi>{githubRepository.name}</bdi>
          {status[githubRepository.status]}
        </div>
      </header>
      <nav aria-label="Project sections" className="flex flex-wrap gap-2">
        <Link href={`${pagePath}/tasks`} className={buttonVariants({ variant: "outline" })}>
          Tasks
        </Link>
        <Link href={`${pagePath}/reports`} className={buttonVariants({ variant: "outline" })}>
          Received reports
        </Link>
        {workspace.isOwner ? (
          <a href={`${pagePath}/time-entries`} className={buttonVariants({ variant: "outline" })}>
            Time
          </a>
        ) : null}
        {workspace.isOwner ? (
          <a
            href={`/app/workspaces/${workspaceId}/invoices?projectId=${project.id}`}
            className={buttonVariants({ variant: "outline" })}
          >
            Invoices
          </a>
        ) : null}
      </nav>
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
      {repositoryLinks && terminalTokens ? (
        <>
          <div id="repository-links" tabIndex={-1}>
            <ManualLinksSection
              kind="repository"
              links={repositoryLinks}
              archived={project.archivedAt !== null}
              pagePath={pagePath}
              apiPath={`/api/v1/workspaces/${workspaceId}/projects/${projectId}/repository-links`}
            />
          </div>
          <TerminalTokens
            key={`${project.id}:${project.archivedAt !== null}`}
            apiPath={`/api/v1/workspaces/${workspaceId}/projects/${projectId}/terminal-tokens`}
            archived={project.archivedAt !== null}
            tokens={terminalTokens}
          />
        </>
      ) : null}
      {workspace.isOwner && project.archivedAt ? (
        <ArchiveForm
          key={project.revision}
          resource="project"
          apiPath={`/api/v1/workspaces/${workspaceId}/projects/${projectId}`}
          pagePath={pagePath}
          revision={project.revision}
          archived
        />
      ) : null}
      {rates && query.success ? (
        <>
          <section aria-labelledby="current-hourly-rate" className="grid gap-1">
            <h2 id="current-hourly-rate" className="font-semibold">
              Current hourly rate
            </h2>
            <p className="text-sm">
              {currentRate ? (
                <RateAmount amount={currentRate.amount} currency={currentRate.currency} />
              ) : (
                "No hourly rate set."
              )}
            </p>
          </section>
          {project.archivedAt === null ? (
            <EditProjectForms
              key={`${project.id}/${project.revision}`}
              pagePath={pagePath}
              workspaceId={workspaceId}
              project={project}
              clients={clients ?? []}
              currentRate={currentRate}
              preferredCurrency={preferredCurrency}
            />
          ) : null}
          {project.archivedAt && project.budget !== undefined ? (
            <section aria-labelledby="project-budget" className="grid gap-1">
              <h2 id="project-budget" className="font-semibold">
                Project budget
              </h2>
              <p className="text-sm">
                {project.budget ? (
                  <span className="font-medium tabular-nums">
                    {project.budget.amount} {project.budget.currency}
                  </span>
                ) : (
                  "No budget set."
                )}
              </p>
            </section>
          ) : null}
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
                  <Link href={pagePath} className={buttonVariants({ variant: "outline" })}>
                    Latest rates
                  </Link>
                ) : null}
                {rates.pagination.nextCursor ? (
                  <Link
                    href={`${pagePath}?${new URLSearchParams({ cursor: rates.pagination.nextCursor })}`}
                    className={buttonVariants({ variant: "outline" })}
                  >
                    Earlier rates
                  </Link>
                ) : null}
              </nav>
            ) : null}
          </section>
        </>
      ) : null}
    </main>
  );
}
