export type AgentType = "claude" | "codex" | "opencode" | "pi" | "unknown";
export type AgentStatus = "idle" | "working" | "blocked" | "done" | "unknown";

export type AgentObservation = Readonly<{
  provider: "herdr";
  agentSessionId: string;
  observationId: string;
  agentType: AgentType;
  status: AgentStatus;
  observedAt: string;
  order: number;
}>;
