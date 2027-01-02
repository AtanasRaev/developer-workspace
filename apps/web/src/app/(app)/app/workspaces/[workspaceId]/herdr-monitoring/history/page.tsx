import { PageHead } from "@/components/app/shell/page-head";
import { HerdrHistoryQuery } from "@devws/contracts/herdr-history";
import { HistoryGuard } from "@/components/app/history-guard";
import { AgentHistory } from "@/components/app/herdr-history";
import { deviceChoice } from "@/components/app/herdr-history-data";
import { projectChoices } from "@/components/app/project-choices";
import type { Params } from "@/components/app/work-history/query";
import { ApiError } from "@/lib/api/errors";
import { requirePageSession } from "@/lib/page-session";
import { alertSummary } from "@/modules/herdr/alerts";
import { listHerdrDevices } from "@/modules/herdr/devices";
import { readHistory } from "@/modules/herdr/history";
import { listProfiles } from "@/modules/herdr/profiles";
import { loadProjectPage } from "../../projects/page-data";

export const metadata = { title: "History · AI agents · DevAxis" };

export default async function HistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Params>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const { workspaceId } = await params;
  const path = `/app/workspaces/${workspaceId}/herdr-monitoring/history`;
  const guard = <HistoryGuard userId={principal.userId} />;
  const invalid = (
    <main id="main-content" tabIndex={-1} className="grid gap-4">
      {guard}
      <PageHead title="AI agents" />
      <p>
        Check the history filters and date. Choose a date from the last 13 months through today.
      </p>
      <a className="w-fit underline" href={path}>
        Back to History
      </a>
    </main>
  );
  const devices = await loadProjectPage(() => listHerdrDevices(principal, workspaceId));
  const input = await searchParams;
  const entries = Object.entries(input).filter(
    ([key, value]) =>
      value !== "" ||
      ![
        "period",
        "date",
        "groupBy",
        "deviceId",
        "profileId",
        "role",
        "agentType",
        "projectId",
      ].includes(key),
  );
  const parsed = HerdrHistoryQuery.safeParse(Object.fromEntries(entries));
  if (!parsed.success || parsed.data.detail !== undefined) return invalid;
  const query = parsed.data;
  const [profiles, projects, summary] = await loadProjectPage(() =>
    Promise.all([
      listProfiles(principal, workspaceId, { archived: "all" }),
      projectChoices(principal, workspaceId, "include"),
      alertSummary(principal, workspaceId),
    ]),
  );
  if (
    (query.deviceId && !devices.some((d) => d.id === query.deviceId)) ||
    (query.profileId && !profiles.data.some((p) => p.id === query.profileId)) ||
    (query.projectId && !projects.some((p) => p.id === query.projectId))
  )
    return invalid;
  const report = await loadProjectPage(async () => {
    try {
      return await readHistory(
        principal,
        workspaceId,
        query.period === "day" ? { ...query, detail: "true" } : query,
      );
    } catch (error) {
      if (error instanceof ApiError && error.code === "VALIDATION_ERROR") return null;
      throw error;
    }
  });
  if (!report) return invalid;
  return (
    <>
      {guard}
      <AgentHistory
        {...{ workspaceId, path, report, query }}
        unread={summary.unread}
        devices={devices.map(({ id, name, revokedAt }) =>
          deviceChoice({ id, name, revoked: !!revokedAt }),
        )}
        profiles={profiles.data.map(({ id, name, archivedAt }) => ({
          id,
          name,
          archived: !!archivedAt,
        }))}
        projects={projects.map(({ id, name, archived }) => ({
          id,
          archived,
          name: archived ? name.replace(/ \(archived\)$/, "") : name,
        }))}
      />
    </>
  );
}
