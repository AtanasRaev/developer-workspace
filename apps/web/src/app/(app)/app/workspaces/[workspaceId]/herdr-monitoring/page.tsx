import { PageHead } from "@/components/app/shell/page-head";
import { HerdrMonitoringQuery } from "@devws/contracts/herdr-monitoring";
import { HerdrMonitoring } from "@/components/app/herdr-monitoring";
import { monitoringSnapshot } from "@/components/app/herdr-snapshot";
import { requirePageSession } from "@/lib/page-session";
import { alertSummary } from "@/modules/herdr/alerts";
import { listHerdrDevices } from "@/modules/herdr/devices";
import { getHerdrMonitoringPageData } from "@/modules/herdr/monitoring";
import { loadProjectPage } from "../projects/page-data";

export const metadata = { title: "AI agents · DevAxis" };

async function snapshot(
  principal: Awaited<ReturnType<typeof requirePageSession>>,
  workspaceId: string,
  query: HerdrMonitoringQuery,
) {
  const [page, devices] = await Promise.all([
    getHerdrMonitoringPageData(principal, workspaceId, query),
    listHerdrDevices(principal, workspaceId),
  ]);
  return monitoringSnapshot(page, devices);
}

export default async function HerdrMonitoringPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const { workspaceId } = await params;
  const parsed = HerdrMonitoringQuery.safeParse(await searchParams);
  if (!parsed.success) {
    await loadProjectPage(() => listHerdrDevices(principal, workspaceId));
    return (
      <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-4">
        <PageHead title="AI agents" />
        <p role="alert">Invalid monitoring query.</p>
      </main>
    );
  }
  const query = parsed.data;
  const [initial, summary] = await loadProjectPage(() =>
    Promise.all([snapshot(principal, workspaceId, query), alertSummary(principal, workspaceId)]),
  );
  return (
    <HerdrMonitoring
      initial={initial}
      unread={summary.unread}
      query={query}
      workspaceId={workspaceId}
      userId={principal.userId}
    />
  );
}
