import type { AgentObservation, AgentStatus, AgentType } from "./agent-observation.ts";
import { parseAgentList, parsePong, readHerdrResult } from "./herdr-discovery-contract.ts";

type HerdrSelection = Readonly<{
  endpoint: string;
  workspaceIds: readonly string[];
}>;

export class HerdrDiscoveryApproval {
  #endpoint: string;
  #workspaceIds: Set<string>;
  #withdrawn = false;

  constructor(selection: HerdrSelection) {
    this.#endpoint = selection.endpoint;
    this.#workspaceIds = new Set(selection.workspaceIds);
  }

  withdraw(): void {
    this.#withdrawn = true;
  }

  permits(endpoint: string, workspaceIds: ReadonlySet<string>): boolean {
    return (
      !this.#withdrawn &&
      endpoint.length > 0 &&
      this.#endpoint === endpoint &&
      workspaceIds.size > 0 &&
      this.#workspaceIds.size === workspaceIds.size &&
      [...workspaceIds].every((id) => id.length > 0 && this.#workspaceIds.has(id))
    );
  }
}

type HerdrMethod = "ping" | "agent.list";
type HerdrRequest = Readonly<{
  id: string;
  method: HerdrMethod;
  params: Record<string, never>;
}>;

export type HerdrDiscoveryTransport = (
  endpoint: string,
  request: HerdrRequest,
) => Promise<Uint8Array>;

const agentTypes: readonly AgentType[] = ["claude", "codex", "opencode", "pi"];
const statuses: readonly AgentStatus[] = ["idle", "working", "blocked", "done"];

export async function discoverHerdrAgents(
  selection: HerdrSelection,
  approval: HerdrDiscoveryApproval | undefined,
  transport: HerdrDiscoveryTransport,
): Promise<AgentObservation[]> {
  const { endpoint } = selection;
  const workspaceIds = new Set(selection.workspaceIds);
  const permitted = () => approval?.permits(endpoint, workspaceIds) === true;

  // The method, request ID, parameters, and endpoint come from the connector.
  async function read(method: HerdrMethod) {
    if (!permitted()) return undefined;
    const id = `discovery:${method}`;
    let reply: Uint8Array;
    try {
      reply = await transport(endpoint, { id, method, params: {} });
    } catch {
      if (!permitted()) return undefined;
      throw new Error("HERDR_READ_FAILED");
    }
    if (!permitted()) return undefined;
    return readHerdrResult(reply, id);
  }

  const pong = await read("ping");
  if (!pong || !permitted()) return [];
  parsePong(pong);

  const inventory = await read("agent.list");
  if (!inventory || !permitted()) return [];
  const agents = parseAgentList(inventory)
    .filter((agent) => workspaceIds.has(agent.workspace_id))
    .map((agent) => ({
      agentType: agentTypes.find((type) => type === agent.agent) ?? ("unknown" as const),
      status: statuses.find((status) => status === agent.agent_status) ?? ("unknown" as const),
    }));

  // Only normalized fields set the order. The order starts again for each inventory.
  agents.sort((a, b) => a.agentType.localeCompare(b.agentType) || a.status.localeCompare(b.status));
  const observedAt = new Date(Date.now()).toISOString();
  return agents.map(({ agentType, status }, index) => ({
    provider: "herdr",
    agentSessionId: crypto.randomUUID(),
    observationId: crypto.randomUUID(),
    agentType,
    status,
    observedAt,
    order: index + 1,
  }));
}
