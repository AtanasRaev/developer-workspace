import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { OverviewLink } from "@/components/app/overview-link";
import { WorkStatusSharingControl } from "@/components/app/work-status-sharing-control";
import { ApiError } from "@/lib/api/errors";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { getWorkStatusSharing, listSharedWorkStatuses } from "@/modules/workspaces/work-status";

export const metadata: Metadata = { title: "Work status · Developer Workspace" };

export default async function TeamWorkStatusPage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const principal = await requirePageSession();
  const { workspaceId } = await params;
  const [team, statuses] = await withPageErrors(() =>
    Promise.all([
      getWorkStatusSharing(principal, workspaceId),
      listSharedWorkStatuses(principal, workspaceId),
    ]).catch((error: unknown) => {
      if (error instanceof ApiError && error.code === "WORKSPACE_NOT_FOUND") notFound();
      throw error;
    }),
  );

  return (
    <main id="main-content" tabIndex={-1} className="grid gap-6">
      <OverviewLink className="w-fit text-sm underline underline-offset-4">
        Back to overview
      </OverviewLink>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Work status</h1>
        <p className="text-sm wrap-anywhere text-muted-foreground">{team.workspaceName}</p>
      </div>
      <WorkStatusSharingControl
        workspaceId={team.workspaceId}
        enabled={team.shareWorkStatus}
        membershipVersion={team.membershipVersion}
      />
      <section aria-labelledby="shared-work-status" className="grid gap-2">
        <h2 id="shared-work-status" className="font-semibold">
          Shared work status
        </h2>
        {statuses.length ? (
          <ul className="grid gap-1">
            {statuses.map(({ userId, name, state }) => (
              <li key={userId} className="wrap-anywhere">
                {name} · {state}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No shared work status.</p>
        )}
      </section>
    </main>
  );
}
