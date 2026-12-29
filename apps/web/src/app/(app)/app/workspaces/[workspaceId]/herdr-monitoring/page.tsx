import { HerdrMonitoringQuery } from "@devws/contracts/herdr-monitoring";
import { HerdrMonitoring } from "@/components/app/herdr-monitoring";
import { monitoringSnapshot } from "@/components/app/herdr-snapshot";
import { requirePageSession } from "@/lib/page-session";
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
        <h1 className="text-2xl font-semibold tracking-tight">AI agents</h1>
        <p role="alert">Invalid monitoring query.</p>
      </main>
    );
  }
  const query = parsed.data;
  const initial = await loadProjectPage(() => snapshot(principal, workspaceId, query));
  return (
    <HerdrMonitoring
      initial={initial}
      query={query}
      workspaceId={workspaceId}
      userId={principal.userId}
    />
  );
}
