import { HerdrAlertsQuery } from "@devws/contracts/herdr-alerts";
import { z } from "zod";
import { AgentAlerts, InvalidAlerts } from "@/components/app/herdr-alerts";
import { shortHerdrId } from "@/components/app/herdr-format";
import { isSupportedTimeZone } from "@/components/app/time-entries/local-time";
import { validRange, type Params } from "@/components/app/work-history/query";
import { calendarRange, localCalendar } from "@/lib/calendar-range";
import { requirePageSession } from "@/lib/page-session";
import { alertPage, alertPreferences, alertTimeZone } from "@/modules/herdr/alerts";
import { listHerdrDevices } from "@/modules/herdr/devices";
import { listProfiles } from "@/modules/herdr/profiles";
import { loadProjectPage } from "../../projects/page-data";

export const metadata = { title: "Alerts · AI agents · DevAxis" };

const period = z.enum(["today", "last7", "last30", "custom"]);

function filters({ period: value, from, to, agentSessionId, ...rest }: Params, zone: string) {
  const parsed = period.safeParse(value ?? (from || to ? "custom" : "last30"));
  if (!parsed.success) return null;
  // A native submission can select Custom range before the date fields appear.
  const mode = parsed.data === "custom" && !from && !to ? "last30" : parsed.data;
  const now = new Date();
  const today = localCalendar(now, zone).local.toPlainDate();
  if (mode === "custom") {
    if (typeof from !== "string" || typeof to !== "string" || !validRange(from, to)) return null;
  } else {
    from = today.subtract({ days: { today: 0, last7: 6, last30: 29 }[mode] }).toString();
    to = today.toString();
  }
  const { start, end } = calendarRange(now, zone, { from, to });
  // Native GET forms send an empty string for each unselected filter.
  for (const key of ["state", "kind", "deviceId", "profileId"]) {
    if (rest[key] === "") delete rest[key];
  }
  const result = HerdrAlertsQuery.safeParse({
    ...rest,
    agentSessionId,
    from: start.toISOString(),
    to: new Date(end.getTime() - 1).toISOString(),
  });
  if (!result.success || (result.data.agentSessionId && !result.data.deviceId)) return null;
  const { kind, state, deviceId, profileId } = result.data;
  return {
    query: result.data,
    controls: {
      period: mode,
      from,
      to,
      kind,
      state,
      deviceId,
      profileId,
      agentSessionId: result.data.agentSessionId,
    },
  };
}

export default async function AlertsPage({
  params,
  searchParams,
}: {
  params: Promise<{ workspaceId: string }>;
  searchParams: Promise<Params>;
}) {
  const principal = await requirePageSession({ readOnly: true });
  const { workspaceId } = await params;
  const [devices, profiles, timezone, enabled] = await loadProjectPage(() =>
    Promise.all([
      listHerdrDevices(principal, workspaceId),
      listProfiles(principal, workspaceId, { archived: "all" }),
      alertTimeZone(principal),
      alertPreferences(principal),
    ]),
  );
  const supported = isSupportedTimeZone(timezone);
  const zone = supported ? timezone : "UTC";
  const paramsIn = await searchParams;
  const filter = filters(paramsIn, zone);
  const path = "/app/workspaces/" + workspaceId + "/herdr-monitoring/alerts";
  const invalid = <InvalidAlerts path={path} userId={principal.userId} />;
  if (!filter) return invalid;
  const { query, controls } = filter;
  if (
    (query.deviceId && !devices.some((d) => d.id === query.deviceId)) ||
    (query.profileId && !profiles.data.some((p) => p.id === query.profileId))
  )
    return invalid;
  const snapshot = await loadProjectPage(() => alertPage(principal, workspaceId, query));
  if (!snapshot) return invalid;
  const search = new URLSearchParams(paramsIn as Record<string, string>);
  search.delete("cursor");
  const first = search.size ? path + "?" + search : path;
  const cursor = snapshot.pagination.nextCursor;
  if (cursor) search.set("cursor", cursor);
  return (
    <AgentAlerts
      userId={principal.userId}
      workspaceId={workspaceId}
      initial={snapshot.summary}
      items={snapshot.data}
      checkedAt={new Date().toISOString()}
      first={first}
      paged={!!query.cursor}
      next={cursor ? path + "?" + search : undefined}
      zone={zone}
      supported={supported}
      controls={controls}
      devices={devices.map(({ id, name, revokedAt }) => [
        id,
        (name || shortHerdrId(id)) + (revokedAt ? " · Revoked" : ""),
      ])}
      profiles={profiles.data.map(({ id, name, archivedAt }) => [
        id,
        name + (archivedAt ? " · Archived" : ""),
      ])}
      enabled={enabled}
    />
  );
}
