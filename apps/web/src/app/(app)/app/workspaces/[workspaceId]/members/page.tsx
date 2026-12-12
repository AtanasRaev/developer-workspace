import { ListWorkspacesQuery } from "@devws/contracts";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { OverviewLink } from "@/components/app/overview-link";
import { buttonVariants } from "@/components/ui/button";
import { ApiError } from "@/lib/api/errors";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { listTeamMembers } from "@/modules/workspaces/members";
import { WORKSPACE_ROLE_LABELS } from "@/components/app/workspace-role-labels";

export const metadata: Metadata = { title: "Team members · Developer Workspace" };

interface TeamMembersPageProps {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<{ cursor?: string | string[] }>;
}

export default async function TeamMembersPage({ params, searchParams }: TeamMembersPageProps) {
  const principal = await requirePageSession();
  const [{ workspaceId }, { cursor }] = await Promise.all([params, searchParams]);
  const query = ListWorkspacesQuery.safeParse({ cursor });
  if (!query.success) notFound();

  const page = await withPageErrors(() =>
    listTeamMembers(principal, workspaceId, query.data).catch((error: unknown) => {
      if (error instanceof ApiError && ["FORBIDDEN", "WORKSPACE_NOT_FOUND"].includes(error.code)) {
        notFound();
      }
      if (error instanceof ApiError && error.code === "VALIDATION_ERROR") return null;
      throw error;
    }),
  );
  const path = `/app/workspaces/${page?.workspaceId ?? workspaceId}/members`;
  return (
    <main className="grid gap-6">
      <OverviewLink className="w-fit text-sm underline underline-offset-4">
        Back to overview
      </OverviewLink>
      <h1 className="text-2xl font-semibold tracking-tight">Team members</h1>
      {page ? (
        <>
          <p className="text-sm wrap-anywhere text-muted-foreground">{page.workspaceName}</p>
          {page.items.length === 0 ? (
            <p className="text-sm">No more team members.</p>
          ) : (
            <ul
              aria-label="Team members"
              className="divide-y divide-border rounded-lg border border-border"
            >
              {page.items.map(({ userId, name, role }) => (
                <li
                  key={userId}
                  className="flex flex-wrap justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm"
                >
                  <span className="font-medium wrap-anywhere">{name}</span>
                  <span>{WORKSPACE_ROLE_LABELS[role]}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="text-sm">This page is no longer available. Open the first page.</p>
      )}
      {query.data.cursor || page?.pagination.nextCursor ? (
        <nav aria-label="Team member pages" className="flex flex-wrap gap-2">
          {query.data.cursor ? (
            <a href={path} className={buttonVariants({ variant: "outline" })}>
              First page
            </a>
          ) : null}
          {page?.pagination.nextCursor ? (
            <a
              href={`${path}?cursor=${page.pagination.nextCursor}`}
              className={buttonVariants({ variant: "outline" })}
            >
              Next page
            </a>
          ) : null}
        </nav>
      ) : null}
    </main>
  );
}
