import type { Readable } from "node:stream";
import { HerdrId } from "@devws/contracts/herdr-values";
import { agentStatuses, type AgentStatus } from "./agent-observation.ts";
import { isObject } from "./herdr-discovery-contract.ts";
import { readLocalJsonLines } from "./local-json-lines.ts";

export type LocalObservation = { agentSessionId: string; status: AgentStatus };
export type HookResult = "off" | "unavailable" | "invalid" | "duplicate" | "accepted";

export function parseLocalObservation(value: unknown): LocalObservation | undefined {
  if (!isObject(value) || Object.keys(value).length !== 3 || value.kind !== "agent_observed")
    return;
  const id = HerdrId.safeParse(value.agentSessionId);
  const status = agentStatuses.find((status) => status === value.status);
  if (id.success && status) return { agentSessionId: id.data, status };
}

export async function readHerdrHooks(
  input: Readable,
  observe: (value: unknown) => HookResult,
  output: (message: string) => void | Promise<void>,
) {
  for await (const value of readLocalJsonLines(input, 256)) {
    await output(JSON.stringify({ status: observe(value) }));
  }
}
