import { randomUUID } from "node:crypto";
import type { HerdrMonitoring } from "@devws/contracts/herdr-monitoring";
import { expect, it } from "vitest";
import { monitoringSnapshot, refreshedSnapshot } from "@/components/app/herdr-snapshot";

function fixture() {
  const id = randomUUID();
  const streamId = randomUUID();
  const checkedAt = new Date().toISOString();
  const reading = {
    agentSessionId: randomUUID(),
    agentType: "pi",
    status: "working",
    provider: "herdr-core",
    observedAt: checkedAt,
  } as const;
  const device: HerdrMonitoring["devices"][number] = {
    id,
    streamId,
    freshness: "online",
    coverage: "current",
    lastHeartbeatAt: checkedAt,
    readings: [reading],
    readingsTruncated: false,
    attention: [],
    attentionTruncated: false,
    olderAlertCursor: null,
    newerAlertCursor: null,
    history: [],
    historyTruncated: false,
    activity: { windowStart: checkedAt, limited: false, byAgentType: [], byProject: [] },
  };
  const link = {
    id: randomUUID(),
    agent: { deviceId: id, streamId, agentSessionId: reading.agentSessionId },
    target: { type: "project" as const, projectId: randomUUID() },
    label: "North",
    archived: false,
    projectColor: null,
    projectIcon: null,
  };
  const data: HerdrMonitoring = {
    checkedAt,
    devices: [device],
    associations: [link],
    associationsTruncated: false,
  };
  const devices = [{ id, name: "Desk", createdAt: checkedAt, revokedAt: null }];
  return { data, device, devices, link, reading };
}

it("keeps suggestions only on readings and discards released profiles on the first load and on refresh", () => {
  const { data, device, devices, reading } = fixture();
  const profile = { id: randomUUID(), name: "Earlier", role: "WORKER" as const };
  const suggestion = {
    profile,
    profileRevision: 1,
    previousSessionId: randomUUID(),
    previousAgentType: reading.agentType,
    agentType: reading.agentType,
  };
  const released = { ...reading, profile, releasedAt: data.checkedAt, suggestion };
  device.readings = [released];
  device.history = [{ ...released, kind: "observation", streamId: device.streamId! }];
  const initial = monitoringSnapshot(
    { data: structuredClone(data), linkAgentTypes: {}, restartedAlerts: device.id },
    devices,
  );
  const next = refreshedSnapshot(initial, data, devices);
  for (const snapshot of [initial, next]) {
    expect(snapshot.restartedAlerts).toBe(device.id);
    const d = snapshot.data.devices[0]!;
    expect(d.readings[0]).toHaveProperty("suggestion", suggestion);
    expect(d.history[0]).not.toHaveProperty("suggestion");
    for (const row of [d.readings[0], d.history[0]]) {
      expect(row).toHaveProperty("profile", null);
    }
  }
});

it("retains a known type and uses the newest matching history for new links only", () => {
  const { data, device, devices, reading, link } = fixture();
  const firstStreamId = randomUUID();
  const durable = { ...link, id: randomUUID(), firstStreamId };
  const unrelated = { ...link, id: randomUUID(), agent: { ...link.agent, streamId: randomUUID() } };
  const initial = monitoringSnapshot(
    { data: structuredClone(data), linkAgentTypes: { [link.id]: "codex" } },
    devices,
  );
  device.readings = [];
  const row = { ...reading, kind: "observation" as const, streamId: device.streamId! };
  const older = { ...row, firstStreamId };
  device.history = [row, { ...older, agentType: "opencode" }, older];
  data.associations.push(durable, unrelated);
  const next = refreshedSnapshot(initial, data, devices);
  expect(next.linkAgentTypes).toEqual({ [link.id]: "codex", [durable.id]: "opencode" });
});

it("retries missing device names but remembers an explicit null", () => {
  const { data, device } = fixture();
  const first = monitoringSnapshot({ data, linkAgentTypes: {} }, []);
  expect(first.names.has(device.id)).toBe(false);
  expect(
    monitoringSnapshot({ data, linkAgentTypes: {} }, [{ id: device.id }]).names.has(device.id),
  ).toBe(false);
  const next = refreshedSnapshot(first, data, [{ id: device.id, name: null }]);
  expect(next.names.get(device.id)).toBeNull();
  expect(refreshedSnapshot(next, data, []).names.has(device.id)).toBe(false);
});
