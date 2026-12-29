import { HerdrMonitoringQuery } from "@devws/contracts/herdr-monitoring";
import { HerdrMonitoring } from "@/components/app/herdr-monitoring";
import { ApiError } from "@/lib/api/errors";
import { getPageSession, requirePageSession } from "@/lib/page-session";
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
  const names = new Map(devices.map(({ id, name }) => [id, name]));
  // Only send names in the requested scope. Earlier profiles are not live identities.
  for (const device of page.data.devices) {
    for (const row of [...device.readings, ...device.history]) {
      if ("suggestion" in row) {
        delete row.suggestion;
        if ("releasedAt" in row && row.releasedAt) Object.assign(row, { profile: null });
      }
    }
  }
  return {
    ...page,
    names: new Map(page.data.devices.map(({ id }) => [id, names.get(id) ?? null])),
  };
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
  const { userId } = principal;
  async function read() {
    "use server";
    const session = await getPageSession(true);
    if (session?.userId !== userId) return null;
    try {
      return await snapshot(session, workspaceId, query);
    } catch (error) {
      if (
        error instanceof ApiError &&
        ["WORKSPACE_NOT_FOUND", "FORBIDDEN", "UNAUTHENTICATED"].includes(error.code)
      )
        return null;
      return undefined;
    }
  }
  return (
    <HerdrMonitoring
      initial={initial}
      read={read}
      workspaceId={workspaceId}
      userId={userId}
      deviceFilter={{ deviceId: query.deviceId, deviceLimit: query.deviceLimit }}
    />
  );
}
