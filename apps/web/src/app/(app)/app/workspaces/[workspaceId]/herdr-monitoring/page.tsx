import { HerdrMonitoringQuery } from "@devws/contracts/herdr-monitoring";
import { HerdrMonitoring } from "@/components/app/herdr-monitoring";
import { HerdrObservations } from "@/components/app/herdr-observations";
import { requirePageSession } from "@/lib/page-session";
import { listHerdrDevices } from "@/modules/herdr/devices";
import { getHerdrMonitoringPageData } from "@/modules/herdr/monitoring";
import { loadProjectPage } from "../projects/page-data";

export const metadata = { title: "Herdr monitoring · Developer Workspace" };

export default async function HerdrMonitoringPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const parsed = HerdrMonitoringQuery.safeParse(await searchParams);
  if (!parsed.success) {
    return (
      <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Herdr monitoring</h1>
        <p role="alert">Invalid monitoring query.</p>
      </main>
    );
  }

  const { workspaceId } = await params;
  const query = parsed.data;
  const [{ data, linkAgentTypes, restartedAlerts }, devices] = await loadProjectPage(() =>
    Promise.all([
      getHerdrMonitoringPageData(principal, workspaceId, query),
      listHerdrDevices(principal, workspaceId),
    ]),
  );
  const names = new Map(devices.map(({ id, name }) => [id, name]));
  const { deviceId, deviceLimit } = query;
  const deviceFilter = {
    ...(deviceId && { deviceId }),
    ...(deviceLimit !== undefined && { deviceLimit }),
  };
  return (
    <main id="main-content" tabIndex={-1} className="grid min-w-0 gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">Herdr monitoring</h1>
      <HerdrMonitoring
        data={{
          associations: data.associations,
          associationsTruncated: data.associationsTruncated,
          devices: data.devices.map(({ id, streamId, coverage, readings, attention }) => ({
            id,
            streamId,
            coverage,
            readings,
            attention,
          })),
        }}
        linkAgentTypes={linkAgentTypes}
        apiPath={`/api/v1/workspaces/${workspaceId}/herdr-monitoring`}
      >
        <HerdrObservations
          restartedAlerts={restartedAlerts}
          names={names}
          data={data}
          deviceFilter={deviceFilter}
        />
      </HerdrMonitoring>
    </main>
  );
}
