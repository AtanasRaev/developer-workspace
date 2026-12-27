import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { readCoreTerminals } from "../herdr-core-contract.ts";
import { occupantIdentity } from "../herdr-connector.ts";
import { parseAgentList, readHerdrResult } from "../herdr-discovery-contract.ts";
import fixture from "./herdr-0.9.5.json" with { type: "json" };
import { agent, CORE_ID, PLANTED } from "./herdr-core-server.ts";
import { HerdrDelivery } from "../herdr-delivery.ts";
import { HerdrLocalState } from "../herdr-local-state.ts";
import { Sessions, bindingFor } from "../herdr-sessions.ts";
import type { manualClock } from "./herdr-manual-clock.ts";

// Run the actual local journal and delivery loop with the server test clock.
export async function openTrial(
  directory: string,
  deviceId: string,
  server: string,
  secret: string,
  clock: ReturnType<typeof manualClock>,
  control: { revoked: boolean; stopAt?: number },
  kind: "process" | "direct" | "shell" | "herdr" = "process",
) {
  const provider = kind === "herdr" ? "herdr" : "herdr-core";
  const state = new HerdrLocalState(directory, clock.now, {}, provider);
  const approval =
    state.approval() ?? state.approve({ endpoint: join(directory, "fake.sock"), scope: "session" });
  const key = Sessions.approve(state, bindingFor(server, deviceId), provider);
  const delivery = new HerdrDelivery(
    { server, deviceId, credential: "b2." + key + "." + secret },
    state,
    { ...clock, wait: async () => {} },
    () => {
      control.revoked = true;
    },
  );
  const signal = new AbortController().signal;
  delivery.begin(approval);
  await delivery.prepare(approval, provider, signal);
  const save = state.writeSessions.bind(state);
  let writes = 0;
  state.writeSessions = (...args) => {
    save(...args);
    if (++writes === control.stopAt) throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
  };
  const sessions = delivery.sessions!;
  function identify(index: number, status: string, pid: number) {
    if (kind === "herdr") {
      const row = {
        ...fixture.inventory.result.agents[index]!,
        agent: "codex",
        agent_status: status,
      };
      const reply = Buffer.from(
        JSON.stringify({ id: "test", result: { type: "agent_list", agents: [row] } }),
      );
      const [a] = parseAgentList(readHerdrResult(reply, "test"));
      return sessions.identify({
        slot: sessions.terminal(a!.terminal_id),
        session: null,
        client: occupantIdentity(a!),
        agentType: "codex",
        since: new Date(clock.now()).toISOString(),
      });
    }
    const row = agent(index ? "t2" : "t1", status, "codex", pid);
    row.status_ms = clock.now();
    if (kind !== "process")
      row.foreground = {
        pid,
        name: "docker",
        argv: [
          "docker",
          "compose",
          "-f",
          PLANTED,
          "exec",
          "x",
          kind === "direct" ? "codex" : "bash",
          PLANTED,
        ],
      };
    const { readings } = readCoreTerminals(
      { terminals: [row], hidden_finished: 0 },
      {
        key: sessions.key,
        coreId: CORE_ID,
        owners: sessions.owners,
        now: clock.now,
        processStart: () => "100",
        finished: (s) => sessions.finish(s),
      },
    );
    return sessions.identify(readings[0]!);
  }
  let last = "";
  let previous = "";
  let order = 0;
  async function read(status: "working" | "blocked", neighbor: boolean, processNumber = 1) {
    sessions.startInventory();
    const inventory = Array.from({ length: neighbor ? 2 : 1 }, (_, index) => ({
      ...identify(index, index ? "idle" : status, index ? 9 : processNumber),
      provider: provider as "herdr" | "herdr-core",
      agentType: "codex" as const,
      status: index ? ("idle" as const) : status,
    }));
    const ids = inventory.map((r) => r.agentSessionId).join(",");
    if (last !== ids) delivery.inventoryChanged();
    last = ids;
    const changes =
      previous !== status
        ? [
            {
              ...inventory[0]!,
              observedAt: new Date(
                Math.max(clock.now(), delivery.minimumObservationTime),
              ).toISOString(),
              order: ++order,
              observationId: randomUUID(),
            },
          ]
        : [];
    previous = status;
    await delivery.deliver(approval, changes, inventory, signal, () => true);
    return inventory[0]!.agentSessionId;
  }
  return { read, delivery };
}

export function approveTrial(
  directory: string,
  server: string,
  deviceId: string,
  credential: string,
) {
  const state = new HerdrLocalState(directory, Date.now, {}, "herdr-core");
  return (
    "b2." +
    Sessions.approve(state, bindingFor(server, deviceId), "herdr-core") +
    "." +
    credential.split(".")[2]
  );
}
