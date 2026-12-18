import type { HerdrLinkInput } from "@devws/contracts/herdr-monitoring";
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
