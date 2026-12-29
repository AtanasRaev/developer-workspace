import type { HerdrMonitoring } from "@devws/contracts/herdr-monitoring";
import type { HerdrDeviceItem } from "@devws/contracts/herdr-values";
import { agentKey, identity } from "./herdr-agent-labels";

type MonitoringPage = {
  data: HerdrMonitoring;
  linkAgentTypes: Record<string, string>;
  restartedAlerts?: string;
};

// Both callers own these response objects. Keep only the names in scope and
// remove tentative and released identities before the page stores the data.
export function monitoringSnapshot(
  page: MonitoringPage,
  devices: Pick<HerdrDeviceItem, "id" | "name">[],
) {
  const visible = new Set(page.data.devices.map(({ id }) => id));
  for (const device of page.data.devices) {
    for (const row of [...device.readings, ...device.history]) {
      if ("suggestion" in row) delete row.suggestion;
      if ("releasedAt" in row && row.releasedAt) Object.assign(row, { profile: null });
    }
  }
  return {
    ...page,
    names: new Map(
      devices
        .filter(({ id, name }) => visible.has(id) && name !== undefined)
        .map(({ id, name }) => [id, name ?? null]),
    ),
  };
}

export type Snapshot = ReturnType<typeof monitoringSnapshot> & {
  savedTypes?: Record<string, string>;
};

export function refreshedSnapshot(
  previous: Snapshot,
  data: HerdrMonitoring,
  devices: Pick<HerdrDeviceItem, "id" | "name">[],
  limit?: number,
): Snapshot {
  if (limit !== undefined) {
    data.devicesTruncated = data.devices.length > limit;
    data.devices = data.devices.slice(0, limit);
    const ids = new Set(data.devices.map((d) => d.id));
    data.associations = data.associations.filter((link) => ids.has(link.agent.deviceId));
  }

  const current = new Map<string, string>();
  const history = new Map<string, string>();
  for (const { id: deviceId, streamId, readings, history: entries } of data.devices) {
    for (const row of readings) {
      const stream = identity(row).firstStreamId ?? streamId;
      if (stream)
        current.set(
          agentKey({ deviceId, streamId: stream, agentSessionId: row.agentSessionId }),
          row.agentType,
        );
    }
    for (const row of entries) {
      if (row.kind !== "observation") continue;
      const key = agentKey({
        deviceId,
        streamId: identity(row).firstStreamId ?? row.streamId,
        agentSessionId: row.agentSessionId,
      });
      if (!history.has(key)) history.set(key, row.agentType);
    }
  }

  // A newer reading can change the displayed type without changing the saved
  // fallback. The GET response has no saved type for links created since load.
  const known = previous.savedTypes ?? previous.linkAgentTypes;
  const savedTypes: Record<string, string> = {};
  const linkAgentTypes: Record<string, string> = {};
  for (const { id, agent, firstStreamId } of data.associations) {
    const key = agentKey(
      typeof firstStreamId === "string" ? { ...agent, streamId: firstStreamId } : agent,
    );
    const reading = current.get(key);
    const type = known[id] ?? reading ?? history.get(key);
    if (type) {
      savedTypes[id] = type;
      linkAgentTypes[id] = reading ?? type;
    }
  }
  return {
    ...monitoringSnapshot(
      { data, linkAgentTypes, restartedAlerts: previous.restartedAlerts },
      devices,
    ),
    savedTypes,
  };
}
