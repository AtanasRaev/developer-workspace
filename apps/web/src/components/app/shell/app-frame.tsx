import { Suspense, type ReactNode } from "react";
import { cookies } from "next/headers";
import { getAuthEnv } from "@/lib/env/server";
import { notFound } from "next/navigation";
import { Icon, type IconName } from "@/components/ui/icon";
import { Avatar, Badge } from "@/components/ui/surfaces";
import { ApiError } from "@/lib/api/errors";
import { toPageFailure } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { getUserName } from "@/modules/identity/me";
import { requireWorkspaceMember } from "@/modules/workspaces/authorization";
import { getWorkspaceSummary, personalWorkspaceForMenu } from "@/modules/workspaces/queries";
import { OverviewLink } from "../overview-link";
import { SignedIn } from "../session-keep-alive";
import { SendFeedback } from "../send-feedback";
import { SignOutButton } from "../sign-out-button";
import { WORKSPACE_ROLE_LABELS } from "../workspace-role-labels";
import { HeaderTitle, NavigationLink, Sidebar } from "./frame-controls";
import FrameError from "./frame-error";
import Loading from "./loading";
import { WorkspaceSwitch } from "./workspace-switch";

function MissingWorkspace(): never {
  notFound();
}

export async function AppFrame({
  children,
  workspaceId,
  actions,
}: {
  children: ReactNode;
  workspaceId?: string;
  actions?: ReactNode;
}) {
  const principal = await requirePageSession({ readOnly: true });
  let workspace, name;
  try {
    if (workspaceId) {
      const access = await requireWorkspaceMember(principal, workspaceId);
      workspace = await getWorkspaceSummary(access);
      if (
        workspace.type === "PERSONAL" &&
        (workspace.role !== "OWNER" || workspace.ownerId !== principal.userId)
      ) {
        throw new ApiError("WORKSPACE_NOT_FOUND");
      }
      name = await getUserName(principal);
    } else {
      [name, workspace] = await Promise.all([
        getUserName(principal),
        personalWorkspaceForMenu(principal),
      ]);
    }
  } catch (error) {
    if (error instanceof ApiError && error.code === "WORKSPACE_NOT_FOUND") {
      // Keep the streamed root 404 for every inaccessible workspace.
      return (
        <Suspense fallback={<Loading />}>
          <MissingWorkspace />
        </Suspense>
      );
    }
    toPageFailure(error);
    return <FrameError />;
  }
  const preference = (await cookies()).get("devaxis-sidebar")?.value;
  const team = workspace?.type === "TEAM";
  const owner = workspace?.role === "OWNER" && workspace.ownerId === principal.userId;
  const destinations: [string, string, IconName][] = [];
  if (workspace) {
    destinations.push(["projects", "Projects", "folders"], ["time", "Time overview", "time"]);
    if (owner) {
      destinations.push(["finances", "Finances", "report"]);
    }
    if (team) {
      destinations.push(["team", "Team", "team"]);
    } else if (owner) {
      destinations.push(["herdr-monitoring", "AI agents", "activity"]);
    }
    if (owner || workspace.role === "ADMIN")
      destinations.push(["settings", "Workspace settings", "settings"]);
  }
  const brand = (
    <>
      <OverviewLink className="flex flex-wrap items-center gap-2 text-[1.375rem] font-semibold tracking-[-0.04em] wrap-anywhere">
        <Icon name="logo" className="size-8 text-primary" />
        <span className="sidebar-label">DevAxis</span>
      </OverviewLink>
      <button
        type="button"
        popoverTarget="server-menu"
        popoverTargetAction="hide"
        className="menu-control hidden shrink-0 rounded-md p-2 hover:bg-muted"
        aria-label="Close menu"
      >
        <Icon name="close" />
      </button>
    </>
  );
  return (
    <div className="flex min-h-dvh flex-col tracking-[-0.01em] lg:flex-row print:block">
      <SignedIn>
        <button
          type="button"
          id="open-menu"
          aria-label="Open menu"
          aria-haspopup="dialog"
          popoverTarget="server-menu"
          className="menu-control absolute top-4 left-[8px] hidden rounded-md p-[8px] hover:bg-muted"
        >
          <Icon name="menu" className="size-[18px]" />
        </button>
        <Sidebar
          defaultCollapsed={preference === "collapsed"}
          secure={getAuthEnv().BETTER_AUTH_URL.startsWith("https://")}
          brand={brand}
          toggle={<Icon name="panel" />}
        >
          <WorkspaceSwitch
            summary={
              <summary
                aria-label={"Switch workspace" + (workspace?.name ? " · " + workspace.name : "")}
                className="flex min-h-11 list-none items-center gap-2 rounded-lg border border-input bg-popover px-3 font-medium hover:bg-muted [&::-webkit-details-marker]:hidden"
              >
                <Icon name={team ? "team" : "person"} />
                <span className="sidebar-label min-w-0 flex-1 truncate">
                  {workspace?.name ?? "Workspaces"}
                </span>
                <Icon name="switch" className="sidebar-detail text-muted-foreground" />
              </summary>
            }
          >
            <a href="/app">Personal</a>
            <a href="/app/teams/invitations">Team invitations</a>
            <a href="/app/teams?help=team-workspaces">Create Team</a>
            <hr />
          </WorkspaceSwitch>
          <nav aria-label="Workspace navigation" className="grid gap-1">
            <NavigationLink href="/app">
              <Icon name="grid-2x2" />
              <span className="sidebar-label">Overview</span>
            </NavigationLink>
            <NavigationLink href="/app/tasks">
              <Icon name="tasks" />
              <span className="sidebar-label">Tasks</span>
            </NavigationLink>
            {!team && (
              <NavigationLink href="/app/teams">
                <Icon name="team" />
                <span className="sidebar-label">Teams</span>
              </NavigationLink>
            )}
            {workspace &&
              destinations.map(([path, label, icon]) => (
                <NavigationLink key={path} href={"/app/workspaces/" + workspace.id + "/" + path}>
                  <Icon name={icon} />
                  <span className="sidebar-label">{label}</span>
                </NavigationLink>
              ))}
          </nav>
          <div className="mt-auto grid gap-1 pt-6">
            <NavigationLink href="/app/settings">
              <Icon name="settings" />
              <span className="sidebar-label">Account settings</span>
            </NavigationLink>
            <a
              id="menu-get-started"
              href="/app?help=get-started"
              className="flex min-h-10 items-center gap-3 rounded-lg px-3 text-nav hover:bg-muted"
            >
              <Icon name="help" />
              <span className="sidebar-label">Help / Get started</span>
            </a>
            <div className="sidebar-profile mt-2 flex min-w-0 flex-wrap items-center gap-2 border-t px-1 py-3">
              <Avatar name={name} />
              <div className="sidebar-detail min-w-14 flex-1 text-sm">
                <p className="truncate font-medium" title={name}>
                  {name}
                </p>
                {workspace && (
                  <span className="text-xs text-muted-foreground">
                    {WORKSPACE_ROLE_LABELS[workspace.role]}
                  </span>
                )}
              </div>
              <SignOutButton>
                <Icon name="exit" />
              </SignOutButton>
            </div>
          </div>
        </Sidebar>
      </SignedIn>
      <div className="min-w-0 flex-1">
        <header className="flex min-h-bar flex-wrap items-center gap-x-3 gap-y-2 border-b px-gutter py-3 max-lg:pl-[48px] print:hidden">
          <SignedIn
            fallback={
              <span className="flex grow items-center gap-2 text-xl font-semibold">
                <Icon name="logo" className="size-8 text-primary" />
                DevAxis
              </span>
            }
          >
            <div className="flex min-w-0 grow basis-48 flex-col items-start gap-x-4 sm:basis-96 sm:flex-row sm:flex-wrap sm:items-center">
              <HeaderTitle />
              {workspace && (
                <span className="flex max-w-full min-w-0 items-center gap-2 text-sm text-muted-foreground sm:grow sm:basis-24 sm:border-l sm:pl-4">
                  <Icon name={team ? "team" : "person"} className="size-4" />
                  <span className="truncate" title={workspace.name}>
                    {workspace.name}
                  </span>
                </span>
              )}
            </div>
          </SignedIn>
          <div className="flex min-w-0 flex-wrap items-center gap-3">
            <SignedIn>
              {actions}
              <a href="/beta" className="rounded-md hover:underline">
                <Badge>Beta</Badge>
              </a>
            </SignedIn>
            <SendFeedback icon={<Icon name="feedback" />} />
          </div>
        </header>
        <div className="mx-auto w-full max-w-5xl px-gutter py-7 has-[[data-task-directory]]:max-w-[100rem] print:max-w-none print:p-0">
          {children}
        </div>
      </div>
    </div>
  );
}
