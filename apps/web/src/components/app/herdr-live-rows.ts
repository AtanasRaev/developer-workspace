import type { HerdrMonitoring } from "@devws/contracts/herdr-monitoring";
import {
  states,
  observedState,
  agentKey,
  identity,
  agentNames as labels,
} from "./herdr-agent-labels";
import { shortHerdrId, workSessionLabel } from "./herdr-format";

const order = Object.keys(states);
export function liveRows(data: HerdrMonitoring, names: ReadonlyMap<string, string | null>) {
  const links = new Map<string, HerdrMonitoring["associations"]>();
  const projects = new Map<string, string>();
  for (const link of data.associations) {
    const { agent, firstStreamId, target, label } = link;
    // Keep legacy links on their original stream even if a session ID is reused.
    const key = agentKey({
      ...agent,
      streamId: typeof firstStreamId === "string" ? firstStreamId : agent.streamId,
    });
    const group = links.get(key) ?? [];
    group.push(link);
    links.set(key, group);
    if (target.type === "project") projects.set(target.projectId, label);
    if (target.type === "workSession")
      projects.set(target.projectId, workSessionLabel(label).project);
  }
  for (const device of data.devices) {
    for (const project of device.activity.byProject) projects.set(project.projectId, project.label);
  }
  const rows = data.devices
    .flatMap(({ id, streamId, readings, coverage }) =>
      readings.map((row) => {
        const { name, role, firstStreamId } = identity(row);
        const { agentSessionId, agentType: type, observedAt, status } = row;
        const key = agentKey({
          deviceId: id,
          streamId: firstStreamId ?? streamId ?? "",
          agentSessionId,
        });
        const deviceName = names.get(id) || shortHerdrId(id);
        const state = observedState(coverage, status);
        const targets = links.get(key) ?? [];
        const session = shortHerdrId(agentSessionId);
        const search = [
          name,
          session,
          role,
          type,
          labels[type],
          row.provider,
          labels[row.provider],
          deviceName,
          ...targets.map((link) => projects.get(link.target.projectId) ?? link.label),
        ]
          .join(" ")
          .toLowerCase();
        return {
          key,
          agentSessionId,
          suggested: "suggestion" in row && !!row.suggestion,
          name,
          role,
          type,
          state,
          status,
          observedAt,
          session,
          deviceName,
          device: id,
          targets,
          search,
          provider: labels[row.provider],
          coverage,
          current: coverage === "current",
        };
      }),
    )
    .sort(
      (a, b) =>
        order.indexOf(a.state) - order.indexOf(b.state) || b.observedAt.localeCompare(a.observedAt),
    );
  return { rows, projects };
}
