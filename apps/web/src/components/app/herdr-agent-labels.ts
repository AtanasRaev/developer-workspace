import type { HerdrProfileSession } from "@devws/contracts/herdr-profiles";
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

type Reading = Pick<HerdrProfileSession, "agentSessionId" | "agentType"> &
  Partial<Pick<HerdrProfileSession, "firstStreamId" | "profile" | "releasedAt">>;

export function assignmentVersion(row?: Partial<HerdrProfileSession>) {
  const suggestion = row?.suggestion;
  const profile = row?.profile;
  return JSON.stringify([
    row?.firstStreamId,
    row?.assignmentRevision,
    row?.releasedAt,
    profile?.id,
    profile?.name,
    profile?.role,
    suggestion?.profile.id,
    suggestion?.profile.name,
    suggestion?.profile.role,
    suggestion?.profileRevision,
    suggestion?.previousSessionId,
    suggestion?.previousAgentType,
    suggestion?.agentType,
  ]);
}

export function identity(row: Reading) {
  const profile = row.releasedAt ? null : row.profile;
  const role = profile?.role;
  return {
    firstStreamId: row.firstStreamId,
    name: profile?.name ?? "Unassigned",
    role: role ? role[0] + role.slice(1).toLowerCase() : "",
  };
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
    function add(streamId: string, row: Reading) {
      const { name, role } = identity(row);
      const { agentSessionId, agentType } = row;
      const agent = { deviceId: id, streamId, agentSessionId };
      const key = agentKey(agent);
      if (!choices.has(key))
        choices.set(key, {
          agent,
          label: [name, role, agentLabel(agent, agentType)].filter(Boolean).join(" · "),
        });
    }
    const current = coverage === "current" && streamId;
    for (const reading of readings) {
      const stream = identity(reading).firstStreamId ?? current;
      if (stream) add(stream, reading);
    }
    if (current) {
      const listed = new Set(readings.map((row) => row.agentSessionId));
      for (const alert of attention) {
        if (!listed.has(alert.agentSessionId)) add(current, alert);
      }
    }
    for (const row of history) {
      if (row.kind !== "observation") continue;
      const stream = identity(row).firstStreamId;
      if (stream) add(stream, row);
    }
    return [...choices.values()];
  });
}

export const agentNames = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  pi: "Pi",
  unknown: "Unknown",
  "herdr-core": "Herdr Core",
  herdr: "Herdr",
};

export const coverageLabels = {
  current: "Current stream",
  stale: "Stale observations",
  awaitingBaseline: "Awaiting baseline",
};
export const freshnessLabels = { online: "Online", offline: "Offline", revoked: "Revoked" };

export const states = {
  blocked: "Needs attention",
  working: "Working",
  done: "Finished turn",
  idle: "Idle",
  unknown: "Unknown",
};
export const tones = {
  blocked: "text-warning",
  working: "text-success",
  done: "text-info",
  idle: "text-muted-foreground",
  unknown: "text-muted-foreground",
};

type Device = HerdrMonitoring["devices"][number];
export function observedState(
  coverage: Device["coverage"],
  status?: Device["readings"][number]["status"],
) {
  return coverage === "current" && status ? status : "unknown";
}

export function agentPath(workspaceId: string, deviceId: string, session: string) {
  return `/app/workspaces/${workspaceId}/herdr-monitoring/agents/${deviceId}/${session}`;
}
