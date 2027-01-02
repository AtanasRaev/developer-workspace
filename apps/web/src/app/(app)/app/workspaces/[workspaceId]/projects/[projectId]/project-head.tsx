import { PageHead } from "@/components/app/shell/page-head";
import { SettingsTitle } from "./settings/saved-head";
import { OverviewMark, OverviewClient, OverviewRepository } from "./overview/mark";
import { ProjectGuard, SettingsBookmark, Icon, ProjectMark } from "./project-guard";
import type { IconName } from "@/components/ui/icon";
import { status } from "@/components/app/github/status";
import { address } from "@/components/app/task-directory/query";
import { listClients } from "@/modules/clients";
import { readGitHubRepository } from "@/modules/github-repositories";
import type { getProjectDetail } from "@/modules/projects";
import type { SessionPrincipal } from "@/modules/workspaces/authorization";
import { WorkspaceTabs } from "../../workspace-tabs";
import { loadProjectPage } from "../page-data";

type Detail = Awaited<ReturnType<typeof getProjectDetail>>;

export function projectTasks({ project, workspace }: Detail) {
  const team = workspace.type === "TEAM";
  return address({
    tab: project.archivedAt ? "archived" : team ? "team" : "personal",
    team: team ? workspace.workspaceId : undefined,
    project: project.id,
    view: "list",
    sort: "updated",
  });
}

export async function renderProjectHead({
  principal,
  project,
  workspace,
  current,
}: Detail & {
  principal: SessionPrincipal;
  current: "Overview" | "GitHub" | "Time" | "Settings" | "Reports";
}) {
  const { workspaceId, isOwner } = workspace;
  const [repo, choices] = await loadProjectPage(() =>
    Promise.all([
      readGitHubRepository(principal, workspaceId, project.id),
      current !== "Settings" && isOwner && project.clientId
        ? listClients(principal, workspaceId)
        : [],
    ]),
  );
  const client = choices.find((c) => c.id === project.clientId);
  const base = "/app/workspaces/" + workspaceId;
  const path = base + "/projects/" + project.id;
  const filter = "?projectId=" + project.id;
  const tabs: Record<string, React.ReactNode> = {};
  let active = "";
  function tab(href: string, name: string, icon: IconName) {
    if (name === current) active = href;
    tabs[href] = (
      <span className="flex items-center gap-2">
        <Icon name={icon} className="size-4" />
        {name}
      </span>
    );
  }
  tab(path, "Overview", "grid-2x2");
  tab(projectTasks({ project, workspace }), "Tasks", "tasks");
  tab(path + "/github", "GitHub", "githubMark");
  tab(base + "/time" + filter, "Time", "time");
  if (isOwner && workspace.type === "PERSONAL")
    tab(base + "/herdr-monitoring/history" + filter, "AI agents", "bot");
  if (isOwner) tab(base + "/finances" + filter, "Finances", "wallet");
  tab(path + "/reports", "Reports", "report");
  if (isOwner) tab(path + "/settings", "Settings", "settings");

  return (
    <>
      <PageHead
        title={
          current === "Overview" ? (
            <OverviewMark nameOnly />
          ) : current === "Settings" ? (
            <SettingsTitle nameOnly />
          ) : (
            project.name
          )
        }
        parent={{
          href: base + "/projects" + (project.archivedAt ? "?archived=true" : ""),
          label: "Projects",
          icon: "folders",
        }}
      />
      <WorkspaceTabs
        userId={principal.userId}
        guardedByWorkPage
        label="Project sections"
        current={active}
        tabs={tabs}
        heading={
          <header className="mb-2 grid min-w-0 gap-2 text-sm wrap-anywhere">
            {current !== "Settings" && current !== "Time" && current !== "Overview" && (
              <ProjectGuard
                access={{
                  workspaceId,
                  userId: principal.userId,
                  role: workspace.role,
                  owner: isOwner,
                }}
              />
            )}
            {current === "Overview" && isOwner && (
              <SettingsBookmark settings={path + "/settings"} />
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-3">
                <h1 className="min-w-0 text-2xl font-semibold tracking-tight [&_svg]:size-7">
                  {current === "Settings" ? (
                    <SettingsTitle />
                  ) : current === "Overview" ? (
                    <OverviewMark />
                  ) : (
                    <ProjectMark
                      id={project.id}
                      name={project.name}
                      icon={project.icon}
                      color={project.color}
                    />
                  )}
                </h1>
                <span
                  className={
                    project.archivedAt
                      ? "rounded-md bg-muted px-2 py-1 text-xs"
                      : "rounded-md bg-emerald-500/10 px-2 py-1 text-xs text-emerald-800 dark:text-emerald-300"
                  }
                >
                  {project.archivedAt ? (
                    "Archived"
                  ) : (
                    <>
                      <span aria-hidden>● </span>Active
                    </>
                  )}
                </span>
              </div>
              <div className="flex flex-wrap gap-3 text-xs text-muted-foreground [&_a:hover]:underline">
                {isOwner && (
                  <>
                    <a href={path + "/time-entries"}>All entries</a>
                    <a href={base + "/invoices" + filter}>Invoices</a>
                  </>
                )}
              </div>
            </div>
            <div className="flex min-w-0 flex-wrap gap-x-4 gap-y-1 text-muted-foreground sm:pl-9">
              <span className="flex min-w-0 items-center gap-1">
                <Icon name="team" className="size-4" />
                <bdi>{workspace.name}</bdi>
              </span>
              <span className="flex min-w-0 flex-wrap items-center gap-1">
                <Icon name="githubMark" className="size-4" />
                {current === "Overview" ? (
                  <OverviewRepository initial={{ name: repo.name, status: repo.status }} />
                ) : (
                  <>
                    <bdi>{repo.name}</bdi>
                    <span>GitHub · {status[repo.status]}</span>
                  </>
                )}
              </span>
              {isOwner && (
                <span className="flex min-w-0 items-center gap-1">
                  <Icon name="clients" className="size-4" />
                  {current === "Settings" ? (
                    <SettingsTitle client />
                  ) : current === "Overview" ? (
                    <OverviewClient
                      initial={
                        client?.name ?? (project.clientId ? "Client unavailable" : "No client")
                      }
                    />
                  ) : (
                    <bdi>
                      {client?.name ?? (project.clientId ? "Client unavailable" : "No client")}
                    </bdi>
                  )}
                </span>
              )}
            </div>
          </header>
        }
      />{" "}
    </>
  );
}
