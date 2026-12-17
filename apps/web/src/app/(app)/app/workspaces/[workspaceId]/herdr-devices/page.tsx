import { HerdrDevices } from "@/components/app/herdr-devices";
import { requirePageSession } from "@/lib/page-session";
import { listHerdrDevices } from "@/modules/herdr/devices";
import { loadProjectPage } from "../projects/page-data";

export const metadata = { title: "Herdr devices · Developer Workspace" };

export default async function HerdrDevicesPage({
  params,
}: {
  params: Promise<{ workspaceId: string }>;
}) {
  const principal = await requirePageSession();
  const { workspaceId } = await params;
  const devices = await loadProjectPage(() => listHerdrDevices(principal, workspaceId));
  return (
    <main id="main-content" tabIndex={-1} className="grid gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">Herdr devices</h1>
      <HerdrDevices devices={devices} apiPath={`/api/v1/workspaces/${workspaceId}/herdr-devices`} />
    </main>
  );
}
