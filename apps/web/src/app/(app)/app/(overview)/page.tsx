import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { Home } from "./home";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { getPageMe } from "@/modules/identity/me";
import { readOnboardingPreference, readOnboardingEvidence } from "@/modules/onboarding";
import { personalWorkspaceForMenu } from "@/modules/workspaces/queries";
export const metadata: Metadata = { title: "Overview · DevAxis" };

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ help?: string | string[] }>;
}) {
  const principal = await requirePageSession();
  const { help } = await searchParams;
  const [me, workspace, preference] = await withPageErrors(() =>
    Promise.all([
      getPageMe(principal),
      personalWorkspaceForMenu(principal),
      readOnboardingPreference(principal),
    ]),
  );
  if (!workspace) notFound();
  const evidence =
    !preference.hidden || help === "get-started"
      ? await withPageErrors(() => readOnboardingEvidence(principal, workspace.id))
      : undefined;
  return (
    <Home
      key={principal.userId + ":" + workspace.id}
      initialNow={new Date().toISOString()}
      workspaceId={workspace.id}
      zone={me.preferences.timezone}
      checklist={
        evidence && { evidence, restore: preference.hidden, requested: help === "get-started" }
      }
    />
  );
}
