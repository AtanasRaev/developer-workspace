import {
  herdrAgentStatuses,
  herdrAgentTypes,
  type HerdrProvider,
} from "@devws/contracts/herdr-values";

export const agentTypes = herdrAgentTypes;
export const agentStatuses = herdrAgentStatuses;

export type AgentType = (typeof agentTypes)[number];
export type AgentStatus = (typeof agentStatuses)[number];

export function normalizeAgent(agent: { agent?: unknown; agent_status: string }) {
  return {
    agentType: agentTypes.find((type) => type === agent.agent) ?? "unknown",
    status: agentStatuses.find((status) => status === agent.agent_status) ?? "unknown",
  } as const;
}

export function compareAgents(a: { agentType: AgentType; status: AgentStatus }, b: typeof a) {
  return a.agentType.localeCompare(b.agentType) || a.status.localeCompare(b.status);
}

export type Provider = (typeof HerdrProvider.options)[number];
export type AgentObservation = Readonly<{
  provider: Provider;
  agentSessionId: string;
  observationId: string;
  agentType: AgentType;
  status: AgentStatus;
  observedAt: string;
  order: number;
}>;
