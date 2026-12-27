import type { HerdrLinkInput, HerdrMonitoring } from "@devws/contracts/herdr-monitoring";
import { shortHerdrId } from "./herdr-format";

type Agent = HerdrLinkInput["agent"];

export function agentKey(agent: Agent) {
  return `${agent.deviceId}/${agent.streamId}/${agent.agentSessionId}`;
}

export function agentLabel(agent: Agent, type: string = "Agent") {
  return `${type} ${shortHerdrId(agent.agentSessionId)} · device ${shortHerdrId(agent.deviceId)} · stream ${shortHerdrId(agent.streamId)}`;
}

// Project, task and work session IDs can share a UUIDv7 time prefix.
export function shortTargetId(id: string) {
  return id.slice(-8);
}

export function removeLinkName(destination: string, targetId: string, source: string) {
  return `Remove link to ${destination} · ID ${shortTargetId(targetId)} for ${source}`;
}

function firstStream({ firstStreamId }: { agentSessionId: string; firstStreamId?: string }) {
  return firstStreamId;
}

export function linkableAgents(
  devices: Pick<
    HerdrMonitoring["devices"][number],
    "id" | "streamId" | "freshness" | "coverage" | "readings" | "history" | "attention"
  >[],
) {
  return devices.flatMap(({ id, streamId, coverage, freshness, readings, history, attention }) => {
    if (freshness === "revoked") return [];
    const choices = new Map<string, { agent: Agent; label: string }>();
    function add(streamId: string, agentSessionId: string, agentType: string) {
      const agent = { deviceId: id, streamId, agentSessionId };
      choices.set(agentKey(agent), { agent, label: agentLabel(agent, agentType) });
    }
    const current = coverage === "current" && streamId;
    for (const reading of readings) {
      const stream = firstStream(reading) ?? current;
      if (stream) add(stream, reading.agentSessionId, reading.agentType);
    }
    if (current) {
      const listed = new Set(readings.map((row) => row.agentSessionId));
      for (const alert of attention) {
        if (!listed.has(alert.agentSessionId)) add(current, alert.agentSessionId, alert.agentType);
      }
    }
    for (const row of history) {
      if (row.kind !== "observation") continue;
      const stream = firstStream(row);
      if (stream) add(stream, row.agentSessionId, row.agentType);
    }
    return [...choices.values()];
  });
}
