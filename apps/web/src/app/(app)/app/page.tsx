import type { Metadata } from "next";
import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { getMe } from "@/modules/identity/me";
import { listWorkspacesForUser } from "@/modules/workspaces/queries";

export const metadata: Metadata = { title: "Overview · Developer Workspace" };

const ROLE_LABELS = { OWNER: "Owner", ADMIN: "Admin", MEMBER: "Member", VIEWER: "Viewer" } as const;
const TYPE_LABELS = { PERSONAL: "Personal", TEAM: "Team" } as const;

/** The overview: the user name and the workspaces with the role of the user. */
export default async function OverviewPage() {
  // The page checks the session itself: Next.js can render a page and its layout in parallel.
  const principal = await requirePageSession();
  const [me, workspaces] = await withPageErrors(() =>
    Promise.all([getMe(principal), listWorkspacesForUser(principal, { limit: 20 })]),
  );
  return (
    <main className="grid grid-cols-[minmax(0,1fr)] gap-6">
      <div className="grid gap-1">
        <h1 className="text-2xl font-semibold tracking-tight wrap-anywhere">
          Welcome, {me.user.name}
        </h1>
        <p className="text-sm text-muted-foreground">Your workspaces</p>
      </div>
      <ul className="grid grid-cols-[minmax(0,1fr)] gap-3" aria-label="Workspaces">
        {workspaces.items.map((workspace) => (
          <li key={workspace.id}>
            <Card>
              <CardHeader>
                <CardTitle className="wrap-anywhere">{workspace.name}</CardTitle>
                <CardDescription>{TYPE_LABELS[workspace.type]} workspace</CardDescription>
              </CardHeader>
              <CardContent className="grid justify-items-start gap-3">
                <p className="text-sm">
                  Your role: <span className="font-medium">{ROLE_LABELS[workspace.role]}</span>
                </p>
                {workspace.type === "PERSONAL" && workspace.role === "OWNER" ? (
                  <div className="flex flex-wrap gap-2">
                    <Link
                      href={`/app/workspaces/${workspace.id}/projects`}
                      className={buttonVariants({ variant: "outline" })}
                    >
                      Projects
                    </Link>
                    <Link
                      href={`/app/workspaces/${workspace.id}/time`}
                      prefetch={false}
                      className={buttonVariants({ variant: "outline" })}
                    >
                      Time overview
                    </Link>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
      {workspaces.items.length === 0 ? (
        <p className="text-sm text-muted-foreground">You have no workspaces.</p>
      ) : null}
      {workspaces.pagination.nextCursor ? (
        <p className="text-sm text-muted-foreground">More workspaces exist.</p>
      ) : null}
    </main>
  );
}
