import type {
  HerdrMonitoring as MonitoringData,
  HerdrMonitoringQuery,
} from "@devws/contracts/herdr-monitoring";
import { HerdrLive } from "./herdr-live";
import { ProjectMark } from "@/components/ui/project-mark";
import { formatHerdrDuration, formatHerdrTimestamp, shortHerdrId } from "./herdr-format";

const freshnessLabels = { online: "Online", offline: "Offline", revoked: "Revoked" };
const coverageLabels = {
  current: "Current stream",
  stale: "Stale observations",
  awaitingBaseline: "Awaiting baseline",
};
const statusLabels = {
  idle: "Idle",
  working: "Working",
  blocked: "Blocked",
  done: "Done",
  unknown: "Unknown",
};

type ActivityTotals = MonitoringData["devices"][number]["activity"]["byAgentType"];

function ActivityTotalsList({
  totals,
  heading: Heading,
}: {
  totals: ActivityTotals;
  heading: "h5" | "h6";
}) {
  return (
    <ul className="grid gap-2">
      {totals.map(
        ({
          agentType,
          sessions,
          observations,
          attentionEvents,
          finishedTurns,
          observedMilliseconds,
        }) => (
          <li key={agentType}>
            <Heading className="font-semibold">{agentType}</Heading>
            <p>
              <span>
                {sessions} {sessions === 1 ? "session" : "sessions"} · {observations}{" "}
                {observations === 1 ? "observation" : "observations"} · {attentionEvents}{" "}
                {attentionEvents === 1 ? "attention event" : "attention events"}
              </span>{" "}
              · {finishedTurns} {finishedTurns === 1 ? "finished turn" : "finished turns"}
            </p>
            {observations === 0 && Object.values(observedMilliseconds).some((ms) => ms > 0) && (
              <p>An earlier reading can supply time while heartbeats continue.</p>
            )}
            <ul className="ms-3 grid gap-1">
              {Object.entries(observedMilliseconds).map(([state, ms]) => (
                <li key={state}>
                  {statusLabels[state as keyof typeof statusLabels]} {formatHerdrDuration(ms)}
                </li>
              ))}
            </ul>
          </li>
        ),
      )}
    </ul>
  );
}

type HistoryItem = MonitoringData["devices"][number]["history"][number];

function historyGroups(history: HistoryItem[]) {
  const groups = new Map<string, HistoryItem[]>();
  for (const item of history) {
    const group = groups.get(item.streamId) ?? [];
    group.push(item);
    groups.set(item.streamId, group);
  }
  return [...groups];
}

type DeviceFilter = Pick<HerdrMonitoringQuery, "deviceId" | "deviceLimit">;

function alertUrl(filter: DeviceFilter, key: string, value: string) {
  const params = new URLSearchParams();
  if (filter.deviceId) params.set("deviceId", filter.deviceId);
  if (filter.deviceLimit !== undefined) params.set("deviceLimit", String(filter.deviceLimit));
  params.set(key, value);
  return "?" + params;
}

function DeviceAlerts({
  device,
  deviceFilter,
}: {
  device: MonitoringData["devices"][number];
  deviceFilter: DeviceFilter;
}) {
  return (
    <>
      {!!device.attention.length && (
        <ul aria-label="Herdr notifications" className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {device.attention.map(({ receiptId, agentSessionId, agentType, observedAt }) => (
            <li
              key={`${receiptId}/${agentSessionId}`}
              className="rounded-lg border bg-warning/5 p-3 text-warning"
            >
              <strong>Needs attention</strong>
              <p>
                {agentType} {agentSessionId.slice(0, 8)} · Observed Blocked
              </p>
              <time dateTime={observedAt}>{formatHerdrTimestamp(observedAt)}</time>
            </li>
          ))}
        </ul>
      )}
      {device.attentionTruncated && <p>More attention alerts are available.</p>}
      {(device.newerAlertCursor || device.olderAlertCursor) && (
        <div className="flex flex-wrap gap-3">
          {device.newerAlertCursor && (
            <a
              href={alertUrl(deviceFilter, "newerAlerts", device.newerAlertCursor)}
              className="underline"
            >
              Newer alerts
            </a>
          )}
          {device.olderAlertCursor && (
            <a
              href={alertUrl(deviceFilter, "olderAlerts", device.olderAlertCursor)}
              className="underline"
            >
              Older alerts
            </a>
          )}
        </div>
      )}
    </>
  );
}

type ObservationProps = {
  workspaceId?: string;
  data: MonitoringData;
  restartedAlerts?: string;
  names: ReadonlyMap<string, string | null>;
  deviceFilter: DeviceFilter;
};

export function HerdrObservations(props: ObservationProps) {
  return (
    <>
      <HerdrLive workspaceId={props.workspaceId} data={props.data} names={props.names} />
      <DeviceObservations {...props} />
    </>
  );
}

function DeviceObservations({
  data,
  names,
  restartedAlerts,
  deviceFilter,
  workspaceId,
}: ObservationProps) {
  const links = new Map<string, MonitoringData["associations"]>();
  for (const link of data.associations) {
    if (!link.firstStreamId) continue;
    const key = link.agent.deviceId + link.firstStreamId + link.agent.agentSessionId;
    const group = links.get(key) ?? [];
    group.push(link);
    links.set(key, group);
  }
  function sessionLinks(
    deviceId: string,
    reading: { agentSessionId: string; firstStreamId?: string },
  ) {
    if (!reading.firstStreamId) return null;
    return links
      .get(deviceId + reading.firstStreamId + reading.agentSessionId)
      ?.map(({ id, origin, label, archived }) => (
        <span key={id}>
          {" "}
          · {origin === "automatic" ? "Automatic" : "Manual"} link to {label}
          {archived ? " · Archived" : ""}
        </span>
      ));
  }
  return (
    <section className="grid min-w-0 gap-3 text-sm" aria-labelledby="herdr-observations">
      <h2 id="herdr-observations" className="text-xl font-semibold">
        Device observations
      </h2>
      {!data.devices.length && (
        <div className="grid justify-items-start gap-2 rounded-xl border bg-card p-5">
          <p>
            {deviceFilter.deviceId !== undefined || deviceFilter.deviceLimit !== undefined
              ? "No matching device."
              : "No enrolled devices."}
          </p>
          {workspaceId && (
            <a
              className="text-accent-foreground underline"
              href={`/app/workspaces/${workspaceId}/herdr-devices`}
            >
              Open Herdr devices
            </a>
          )}
        </div>
      )}
      {data.devices.map((device) => (
        <article
          key={device.id}
          className="grid min-w-0 gap-3 rounded-xl border bg-card p-4 wrap-anywhere [&_summary]:cursor-pointer [&_summary]:border-t [&_summary]:pt-3 [&_summary]:font-medium"
        >
          <h3 className="font-semibold">
            Device {device.id}
            {names.get(device.id) && (
              <>
                {" "}
                · <bdi>{names.get(device.id)}</bdi>
              </>
            )}
          </h3>
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-muted-foreground">
            <p>
              Device freshness <strong>{freshnessLabels[device.freshness]}</strong>
            </p>
            <p>
              Observation coverage <strong>{coverageLabels[device.coverage]}</strong>
            </p>
            {device.lastHeartbeatAt && (
              <p>
                Accepted heartbeat{" "}
                <time dateTime={device.lastHeartbeatAt}>
                  {formatHerdrTimestamp(device.lastHeartbeatAt)}
                </time>
              </p>
            )}
          </div>
          {!device.readings.length && (
            <p>
              {device.coverage === "current"
                ? "No agents observed in this stream."
                : "Agent state unknown."}
            </p>
          )}
          {device.readingsTruncated && <p>Shows the first 256 observed agents.</p>}
          {restartedAlerts === device.id && (
            <p>The alert list starts again at the newest alerts.</p>
          )}
          <DeviceAlerts device={device} deviceFilter={deviceFilter} />
          <details>
            <summary className="cursor-pointer">Recent observed activity</summary>
            <div className="mt-2 grid gap-2">
              <h4 className="font-semibold">Activity by agent type</h4>
              <p>
                Last hour. Gaps and incomplete intervals can reduce coverage. A finished turn is an
                observed change from Working to Done. It says nothing about the result. Short turns
                between readings can go undetected. Working can include commands that still run in
                the background after an agent answers because Herdr reports the agent as working.
                {device.readings.some((reading) => !("firstStreamId" in reading)) &&
                  " The current connector counts a run again when a new stream starts. This can happen when another agent starts or stops."}
              </p>
              {device.activity.limited && (
                <p>
                  Counts of observations, attention events, and finished turns use up to the latest
                  256 submissions in the last hour. Durations can be shorter than the actual time.
                  Some agents can be missing from the summary.
                </p>
              )}
              {device.activity.byAgentType.length ? (
                <ActivityTotalsList totals={device.activity.byAgentType} heading="h5" />
              ) : (
                !device.activity.limited && <p>No observations in this window.</p>
              )}
              {!!device.activity.byProject.length && (
                <h4 className="font-semibold">Activity by project</h4>
              )}
              {device.activity.byProject.map(
                ({ projectId, label, projectColor, projectIcon, byAgentType }) => (
                  <div key={projectId} className="grid gap-1 border-s ps-3">
                    <h5 className="font-semibold">
                      <ProjectMark
                        id={projectId}
                        name={label}
                        color={projectColor}
                        icon={projectIcon}
                      />
                    </h5>
                    <ActivityTotalsList totals={byAgentType} heading="h6" />
                  </div>
                ),
              )}
            </div>
          </details>
          <details>
            <summary className="cursor-pointer">Recent history</summary>
            {device.history.length ? (
              <div className="mt-2 grid gap-2">
                {historyGroups(device.history).map(([streamId, items]) => (
                  <div key={streamId} className="grid gap-1 border-s ps-3">
                    <h4 className="font-semibold">Stream {shortHerdrId(streamId)}</h4>
                    <ul className="grid gap-1">
                      {items.map((item, index) => (
                        <li key={index}>
                          {item.kind === "observation" ? (
                            <>
                              {item.agentType} {shortHerdrId(item.agentSessionId)} · Observed{" "}
                              {statusLabels[item.status]} ·{" "}
                              <time dateTime={item.observedAt}>
                                {formatHerdrTimestamp(item.observedAt)}
                              </time>
                              {sessionLinks(device.id, item)}
                            </>
                          ) : (
                            <>
                              {item.kind === "gap" ? "Observation gap" : "Baseline accepted"} ·{" "}
                              <time dateTime={item.receivedAt}>
                                {formatHerdrTimestamp(item.receivedAt)}
                              </time>
                            </>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                {device.historyTruncated && <p>Shows the latest 50 history entries.</p>}
              </div>
            ) : (
              <p>No recent activity.</p>
            )}
          </details>
        </article>
      ))}
    </section>
  );
}
