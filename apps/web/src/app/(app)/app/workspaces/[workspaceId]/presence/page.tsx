import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { OverviewLink } from "@/components/app/overview-link";
import { TeamPresence } from "@/components/app/team-presence";
import { ApiError } from "@/lib/api/errors";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { getTeamPresencePreference } from "@/modules/workspaces/presence";

export const metadata: Metadata = { title: "Online presence · Developer Workspace" };

export default async function TeamPresencePage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const principal = await requirePageSession();
  const { workspaceId } = await params;
  const team = await withPageErrors(() =>
    getTeamPresencePreference(principal, workspaceId).catch((error: unknown) => {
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
        <h1 className="text-2xl font-semibold tracking-tight">Online presence</h1>
        <p className="text-sm wrap-anywhere text-muted-foreground">{team.workspace.name}</p>
      </div>
      <TeamPresence
        key={team.workspaceId}
        workspaceId={team.workspaceId}
        shareOnlinePresence={team.shareOnlinePresence}
        membershipVersion={team.membershipVersion}
      />
    </main>
  );
}
