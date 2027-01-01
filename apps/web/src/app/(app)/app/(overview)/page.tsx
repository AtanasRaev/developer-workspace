import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { OnboardingChecklist } from "@/components/app/onboarding-checklist";
import { Home } from "./home";
import { withPageErrors } from "@/lib/page-errors";
import { requirePageSession } from "@/lib/page-session";
import { getPageMe } from "@/modules/identity/me";
import { readOnboardingPreference, readOnboardingSteps } from "@/modules/onboarding";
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
  const steps =
    !preference.hidden || help === "get-started"
      ? await withPageErrors(() => readOnboardingSteps(principal, workspace.id))
      : undefined;
  return (
    <Home workspaceId={workspace.id} zone={me.preferences.timezone}>
      {steps && <OnboardingChecklist steps={steps} restore={preference.hidden} />}
    </Home>
  );
}
