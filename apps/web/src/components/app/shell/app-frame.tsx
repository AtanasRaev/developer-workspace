import { FrameScope } from "@/components/app/shell/page-head";
import { Suspense, type ReactNode } from "react";
import { cookies } from "next/headers";
import { getAuthEnv } from "@/lib/env/server";
import { notFound } from "next/navigation";
import { Icon, type IconName } from "@/components/ui/icon";
import { Menu } from "@/components/ui/menu";
import { Avatar } from "@/components/ui/surfaces";
import { ApiError } from "@/lib/api/errors";
import { toPageFailure } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { getUserName } from "@/modules/identity/me";
import { requireWorkspaceMember } from "@/modules/workspaces/authorization";
import { getWorkspaceSummary, personalWorkspaceForMenu } from "@/modules/workspaces/queries";
import { OverviewLink } from "../overview-link";
import { SignedIn } from "../session-keep-alive";
import { SignOutButton } from "../sign-out-button";
import { WORKSPACE_ROLE_LABELS } from "../workspace-role-labels";
import { NavigationLink, SendFeedback, Sidebar } from "./frame-controls";
import FrameError from "./frame-error";
import Loading from "./loading";
import { WorkspaceSwitch } from "./workspace-switch";

function MissingWorkspace(): never {
  notFound();
}

export async function AppFrame({
  children,
  workspaceId,
}: {
  children: ReactNode;
  workspaceId?: string;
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
    destinations.push(["projects", "Projects", "folders"], ["time", "Time tracking", "time"]);
    if (!team && owner) destinations.push(["herdr-monitoring", "AI agents", "bot"]);
    if (owner) destinations.push(["finances", "Finances", "wallet"]);
    if (team) destinations.push(["team", "Team", "team"]);
  }
  const brand = (
    <>
      <OverviewLink className="flex flex-wrap items-center gap-2 text-[1.375rem] font-semibold tracking-[-0.04em] wrap-anywhere">
        <Icon name="logo" className="size-7 text-primary" />
        <span className="sidebar-label">DevAxis</span>
      </OverviewLink>
      <a
        className="sidebar-detail rounded bg-accent px-1 text-[10px] font-semibold text-accent-foreground"
        href="/beta"
      >
        Beta
      </a>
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
            teamId={team ? workspace?.id : undefined}
            settings={
              workspace && (owner || workspace.role === "ADMIN") ? (
                <NavigationLink href={"/app/workspaces/" + workspace.id + "/settings"}>
                  <Icon name="settings" />
                  Workspace settings
                </NavigationLink>
              ) : null
            }
            summary={
              <summary
                aria-label={"Switch workspace" + (workspace?.name ? " · " + workspace.name : "")}
                className="flex min-h-11 list-none items-center gap-2 rounded-lg border border-input bg-popover px-3 font-medium hover:bg-muted [&::-webkit-details-marker]:hidden"
              >
                <Icon name={team ? "team" : "person"} />
                <span title={workspace?.name} className="sidebar-label min-w-0 flex-1 truncate">
                  {workspace?.name ?? "Workspaces"}
                </span>
                <Icon name="switch" className="sidebar-detail text-muted-foreground" />
              </summary>
            }
          />
          <nav aria-label="Workspace navigation" className="grid gap-1">
            <NavigationLink href="/app">
              <Icon name="grid-2x2" />
              <span className="sidebar-label">Overview</span>
            </NavigationLink>
            <NavigationLink href="/app/tasks">
              <Icon name="tasks" />
              <span className="sidebar-label">Tasks</span>
            </NavigationLink>

            {workspace &&
              destinations.map(([path, label, icon]) => (
                <NavigationLink key={path} href={"/app/workspaces/" + workspace.id + "/" + path}>
                  <Icon name={icon} />
                  <span className="sidebar-label">{label}</span>
                </NavigationLink>
              ))}
            {!team && (
              <NavigationLink href="/app/teams">
                <Icon name="team" />
                <span className="sidebar-label">Team</span>
              </NavigationLink>
            )}
          </nav>
          <div className="mt-auto grid grid-cols-1 gap-1 pt-6">
            <NavigationLink href="/app/settings">
              <Icon name="settings" />
              <span className="sidebar-label">Settings</span>
            </NavigationLink>

            <Menu
              label="Help options"
              summary={
                <summary
                  id="menu-get-started"
                  className="flex min-h-[41px] cursor-pointer list-none items-center gap-3 rounded-lg px-3 text-nav hover:bg-muted"
                >
                  <Icon name="help" />
                  <span className="sidebar-label">Help &amp; feedback</span>
                </summary>
              }
            >
              <a href="/app?help=get-started">
                <Icon name="tasks" />
                Get started
              </a>
              <div id="feedback-slot" />
              <a href="/app/settings/feedback">
                <Icon name="feedback" />
                My feedback
              </a>
              <a href="/beta">
                <Icon name="help" />
                About the beta
              </a>
            </Menu>
            <div className="sidebar-profile mt-2 border-t">
              <Menu
                label="Profile options"
                summary={
                  <summary className="flex min-h-[69px] cursor-pointer list-none items-center gap-2 px-1 text-sm font-medium hover:text-primary">
                    <span className="sr-only">Profile · </span>
                    <Avatar name={name} />
                    <span className="sidebar-label min-w-0 flex-1 truncate" title={name}>
                      {name}
                    </span>
                    {workspace && (
                      <span className="sr-only">{WORKSPACE_ROLE_LABELS[workspace.role]}</span>
                    )}
                    <Icon name="switch" className="sidebar-detail text-muted-foreground" />
                  </summary>
                }
              >
                <a href="/app/settings">
                  <Icon name="settings" />
                  Settings
                </a>
                <SignOutButton>
                  <Icon name="exit" />
                </SignOutButton>
              </Menu>
            </div>
          </div>
        </Sidebar>
      </SignedIn>
      <div className="min-w-0 flex-1">
        <FrameScope value={workspace ? { id: workspace.id, name: workspace.name, team } : null}>
          <div className="frame-content w-full px-gutter pb-7 print:p-0">{children}</div>
        </FrameScope>

        <SendFeedback icon={<Icon name="feedback" />} />
      </div>
    </div>
  );
}
