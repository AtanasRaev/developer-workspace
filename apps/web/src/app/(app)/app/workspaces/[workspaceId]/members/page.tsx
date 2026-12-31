import { ListWorkspacesQuery } from "@devws/contracts";

import { notFound, redirect } from "next/navigation";
import { ApiError } from "@/lib/api/errors";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { listTeamMembers } from "@/modules/workspaces/members";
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
  redirect(`/app/workspaces/${page?.workspaceId ?? workspaceId}/team`);
}
