import { AppFrame } from "@/components/app/shell/app-frame";
import type { WorkspaceListItem } from "@devws/contracts";
import type { Metadata } from "next";
import { CreateTeamWorkspaceForm } from "@/components/app/create-team-workspace-form";
import { TeamMembershipAction } from "@/components/app/team-membership-action";
import { OnboardingChecklist } from "@/components/app/onboarding-checklist";
import { MonthlyDashboard } from "@/components/app/monthly-dashboard";
import { readWorkspacePageCursor, WorkspacePageLinks } from "@/components/app/workspace-page-links";
import { WORKSPACE_ROLE_LABELS } from "@/components/app/workspace-role-labels";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { getPageMe } from "@/modules/identity/me";
import { readOnboardingPreference, readOnboardingSteps } from "@/modules/onboarding";
import { getMonthlyDashboard } from "@/modules/time-tracking/monthly-dashboard";
import { listWorkspacesForUser } from "@/modules/workspaces/queries";

export const metadata: Metadata = { title: "Overview · DevAxis" };

const TYPE_LABELS = { PERSONAL: "Personal", TEAM: "Team" } as const;

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ cursor?: string | string[]; help?: string | string[] }>;
}) {
  // The page checks the session itself: Next.js can render a page and its layout in parallel.
  const principal = await requirePageSession();
  const { cursor, help } = await searchParams;
  const after = readWorkspacePageCursor(cursor);
  const [me, workspaces, dashboard, preference] = await withPageErrors(() =>
    Promise.all([
      getPageMe(principal),
      listWorkspacesForUser(principal, { limit: 20, order: "desc", after }),
      getMonthlyDashboard(principal),
      readOnboardingPreference(principal),
    ]),
  );
  const steps =
    !preference.hidden || help === "get-started"
      ? await withPageErrors(() => readOnboardingSteps(principal, dashboard.workspaceId))
      : undefined;
  const workspaceCards: Pick<
    WorkspaceListItem,
    "id" | "name" | "role" | "type" | "membershipVersion"
  >[] = [
    { id: dashboard.workspaceId, name: dashboard.workspaceName, role: "OWNER", type: "PERSONAL" },
    ...workspaces.items.filter(({ id }) => id !== dashboard.workspaceId),
  ];
  const overview = (
    <main id="main-content" tabIndex={-1} className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <div className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">
          Welcome, {me.user.name}
        </h1>
        <p className="text-sm text-muted-foreground">Your workspaces</p>
      </div>
      {steps && <OnboardingChecklist steps={steps} focusHeading={help === "get-started"} />}
      <a href="/app/invitations" className="w-fit text-sm underline underline-offset-4">
        Team invitations
      </a>
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-3" aria-label="Workspaces">
        {workspaceCards.map((workspace) => (
          <li key={workspace.id}>
            <Card>
              <CardHeader>
                <CardTitle className="wrap-anywhere">{workspace.name}</CardTitle>
                <CardDescription>{TYPE_LABELS[workspace.type]} workspace</CardDescription>
              </CardHeader>
              <CardContent className="grid justify-items-start gap-3">
                <p className="text-sm">
                  Your role:{" "}
                  <span className="font-medium">{WORKSPACE_ROLE_LABELS[workspace.role]}</span>
                </p>
                {workspace.role === "OWNER" || workspace.role === "ADMIN" ? (
                  <a
                    href={`/app/workspaces/${workspace.id}/settings`}
                    className={buttonVariants({ variant: "outline" })}
                  >
                    Workspace settings
                  </a>
                ) : null}
                {dashboard.workspaceId === workspace.id ? (
                  <>
                    <nav aria-label="Personal workspace" className="flex flex-wrap gap-2">
                      <a
                        href={`/app/workspaces/${workspace.id}/projects`}
                        className={buttonVariants({ variant: "outline" })}
                      >
                        Projects
                      </a>
                      <a
                        href={`/app/workspaces/${workspace.id}/time`}
                        className={buttonVariants({ variant: "outline" })}
                      >
                        Time overview
                      </a>
                      <a
                        href={`/app/workspaces/${workspace.id}/development-cost-report`}
                        className={buttonVariants({ variant: "outline" })}
                      >
                        Development cost report
                      </a>
                    </nav>
                    <MonthlyDashboard dashboard={dashboard} />
                    <nav aria-label="Herdr" className="flex flex-wrap gap-2">
                      <a
                        href={`/app/workspaces/${workspace.id}/herdr-devices`}
                        className={buttonVariants({ variant: "outline" })}
                      >
                        Herdr devices
                      </a>
                      <a
                        href={`/app/workspaces/${workspace.id}/herdr-monitoring`}
                        className={buttonVariants({ variant: "outline" })}
                      >
                        Herdr monitoring
                      </a>
                    </nav>
                  </>
                ) : workspace.type === "TEAM" ? (
                  <nav aria-label="Team workspace" className="flex flex-wrap gap-2">
                    <a
                      href={`/app/workspaces/${workspace.id}/projects`}
                      className={buttonVariants({ variant: "outline" })}
                    >
                      Projects
                    </a>
                    <a
                      href={`/app/workspaces/${workspace.id}/work-status`}
                      className={buttonVariants({ variant: "outline" })}
                    >
                      Work status
                    </a>
                    <a
                      href={`/app/workspaces/${workspace.id}/presence`}
                      className={buttonVariants({ variant: "outline" })}
                    >
                      Online presence
                    </a>
                    {workspace.role === "OWNER" ? (
                      <a
                        href={`/app/workspaces/${workspace.id}/time`}
                        className={buttonVariants({ variant: "outline" })}
                      >
                        Time summary
                      </a>
                    ) : null}
                    {workspace.role === "OWNER" ? (
                      <a
                        href={`/app/workspaces/${workspace.id}/development-cost-report`}
                        className={buttonVariants({ variant: "outline" })}
                      >
                        Development cost report
                      </a>
                    ) : null}
                    {workspace.role === "OWNER" ? (
                      <a
                        href={`/app/workspaces/${workspace.id}/members`}
                        className={buttonVariants({ variant: "outline" })}
                      >
                        Team members
                      </a>
                    ) : workspace.membershipVersion !== undefined ? (
                      <TeamMembershipAction
                        key={workspace.membershipVersion ?? "legacy"}
                        action="leave"
                        workspaceId={workspace.id}
                        userId={principal.userId}
                        membershipVersion={workspace.membershipVersion}
                      />
                    ) : null}
                  </nav>
                ) : null}
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
      <WorkspacePageLinks path="/app" after={after} nextCursor={workspaces.pagination.nextCursor} />
      <section aria-labelledby="team-workspaces" className="grid gap-3">
        <h2 id="team-workspaces" className="font-semibold">
          Team workspaces
        </h2>
        {!after && workspaceCards.length === 1 && (
          <p className="text-sm text-muted-foreground">
            No Team workspaces. Create one to work with other developers.
          </p>
        )}
        <CreateTeamWorkspaceForm />
      </section>
    </main>
  );
  return <AppFrame>{overview}</AppFrame>;
}
