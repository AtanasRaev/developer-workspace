import { HerdrMonitoring } from "@/components/app/herdr-monitoring";
import { requirePageSession } from "@/lib/page-session";
import { getHerdrMonitoring } from "@/modules/herdr/monitoring";
import { loadProjectPage } from "../projects/page-data";

export const metadata = { title: "Herdr monitoring · Developer Workspace" };

export default async function HerdrMonitoringPage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const principal = await requirePageSession();
  const { workspaceId } = await params;
  const data = await loadProjectPage(() => getHerdrMonitoring(principal, workspaceId));
  return (
    <main className="grid min-w-0 gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">Herdr monitoring</h1>
      <HerdrMonitoring data={data} apiPath={`/api/v1/workspaces/${workspaceId}/herdr-monitoring`} />
    </main>
  );
}
