import type {
  HerdrMonitoring as MonitoringData,
  HerdrMonitoringQuery,
} from "@devws/contracts/herdr-monitoring";
import Link from "next/link";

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

function ActivityTotalsList({ totals }: { totals: ActivityTotals }) {
  return (
    <ul className="grid gap-2">
      {totals.map(
        ({ agentType, sessions, observations, attentionEvents, observedMilliseconds }) => (
          <li key={agentType}>
            <strong>{agentType}</strong> · {sessions} {sessions === 1 ? "session" : "sessions"} ·{" "}
            {observations} {observations === 1 ? "observation" : "observations"} · {attentionEvents}{" "}
            {attentionEvents === 1 ? "attention event" : "attention events"}
            <ul className="ms-3 grid gap-1">
              {Object.entries(observedMilliseconds).map(([state, ms]) => (
                <li key={state}>
                  {statusLabels[state as keyof typeof statusLabels]} {(ms / 1000).toFixed(3)} s
                </li>
              ))}
            </ul>
          </li>
        ),
      )}
    </ul>
  );
}

type DeviceFilter = Pick<HerdrMonitoringQuery, "deviceId" | "deviceLimit">;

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
        <ul aria-label="Herdr notifications" className="grid gap-2">
          {device.attention.map(({ receiptId, agentSessionId, agentType, observedAt }) => (
            <li key={`${receiptId}/${agentSessionId}`} className="rounded-md border p-2">
              <strong>Needs attention</strong>
              <p>
                {agentType} {agentSessionId.slice(0, 8)} · Observed Blocked
              </p>
              <time dateTime={observedAt}>{observedAt}</time>
            </li>
          ))}
        </ul>
      )}
      {device.attentionTruncated && <p>More attention alerts are available.</p>}
      {(device.newerAlertCursor || device.olderAlertCursor) && (
        <div className="flex flex-wrap gap-3">
          {device.newerAlertCursor && (
            <Link
              prefetch={false}
              href={{ query: { ...deviceFilter, newerAlerts: device.newerAlertCursor } }}
              className="underline"
            >
              Newer alerts
            </Link>
          )}
          {device.olderAlertCursor && (
            <Link
              prefetch={false}
              href={{ query: { ...deviceFilter, olderAlerts: device.olderAlertCursor } }}
              className="underline"
            >
              Older alerts
            </Link>
          )}
        </div>
      )}
    </>
  );
}

export function HerdrObservations({
  data,
  deviceFilter,
}: {
  data: MonitoringData;
  deviceFilter: DeviceFilter;
}) {
  return (
    <section className="grid gap-3" aria-labelledby="herdr-observations">
      <h2 id="herdr-observations" className="text-xl font-semibold">
        Device observations
      </h2>
      <p>
        Checked at <time dateTime={data.checkedAt}>{data.checkedAt}</time>
      </p>
      {!data.devices.length && (
        <p>
          {deviceFilter.deviceId !== undefined || deviceFilter.deviceLimit !== undefined
            ? "No matching device."
            : "No enrolled devices."}
        </p>
      )}
      {data.devices.map((device) => (
        <article key={device.id} className="grid min-w-0 gap-2 rounded-lg border p-3 wrap-anywhere">
          <h3 className="font-semibold">Device {device.id}</h3>
          <p>
            Device freshness <strong>{freshnessLabels[device.freshness]}</strong>
          </p>
          <p>
            Observation coverage <strong>{coverageLabels[device.coverage]}</strong>
          </p>
          {device.lastHeartbeatAt && (
            <p>
              Accepted heartbeat{" "}
              <time dateTime={device.lastHeartbeatAt}>{device.lastHeartbeatAt}</time>
            </p>
          )}
          {device.readings.length ? (
            <ul className="grid gap-1">
              {device.readings.map((reading) => (
                <li key={reading.agentSessionId}>
                  {reading.agentType} {reading.agentSessionId.slice(0, 8)} · Last observed{" "}
                  {statusLabels[reading.status]} ·{" "}
                  <time dateTime={reading.observedAt}>{reading.observedAt}</time>
                </li>
              ))}
            </ul>
          ) : (
            <p>
              {device.coverage === "current"
                ? "No agents observed in this stream."
                : "Agent state unknown."}
            </p>
          )}
          {device.readingsTruncated && <p>Shows the first 256 observed agents.</p>}
          <DeviceAlerts device={device} deviceFilter={deviceFilter} />
          <details>
            <summary className="cursor-pointer">Recent observed activity</summary>
            <div className="mt-2 grid gap-2">
              <p>Last hour. Gaps and incomplete intervals can reduce coverage.</p>
              {device.activity.limited && <p>Shows activity from the latest 256 submissions.</p>}
              {device.activity.byAgentType.length ? (
                <ActivityTotalsList totals={device.activity.byAgentType} />
              ) : (
                <p>No observations in this window.</p>
              )}
              {device.activity.byProject.map(({ projectId, label, byAgentType }) => (
                <div key={projectId} className="grid gap-1 border-s ps-3">
                  <strong>{label}</strong>
                  <ActivityTotalsList totals={byAgentType} />
                </div>
              ))}
            </div>
          </details>
          <details>
            <summary className="cursor-pointer">Recent history</summary>
            {device.history.length ? (
              <ul className="mt-2 grid gap-1 border-s pl-3">
                {device.history.map((item, index) => (
                  <li key={index}>
                    {item.kind === "observation" ? (
                      <>
                        {item.agentType} {item.agentSessionId.slice(0, 8)} · Stream{" "}
                        {item.streamId.slice(0, 8)} · Observed {statusLabels[item.status]} ·{" "}
                        <time dateTime={item.observedAt}>{item.observedAt}</time>
                      </>
                    ) : (
                      <>
                        {item.kind === "gap" ? "Observation gap" : "Baseline accepted"} ·{" "}
                        <time dateTime={item.receivedAt}>{item.receivedAt}</time>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p>No recent activity.</p>
            )}
          </details>
        </article>
      ))}
    </section>
  );
}
