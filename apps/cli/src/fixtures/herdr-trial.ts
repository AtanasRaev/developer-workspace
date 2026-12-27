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
  type Evidence = "normal" | "missing" | "unchanged" | "old" | "exec";
  let reportAt = clock.now();
  function identify(index: number, status: string, pid: number, evidence: Evidence) {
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
    if (!index && (evidence === "normal" || evidence === "exec")) reportAt = clock.now();
    row.status_ms = index ? clock.now() : reportAt;
    const changed = evidence === "old" || evidence === "exec";
    const argv =
      kind === "process"
        ? changed
          ? ["node", "/bin/codex"]
          : ["codex"]
        : [
            ...(changed ? ["podman"] : ["docker", "compose", "-f", PLANTED]),
            "exec",
            "x",
            kind === "direct" ? "codex" : "bash",
          ];
    row.foreground =
      evidence === "missing" ? null : { pid, name: argv[0], argv: [...argv, PLANTED] };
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
    const reading = readings[0]!;
    if (!reading.session && !reading.client) {
      sessions.retry(reading.slot);
      return;
    }
    return sessions.identify(reading);
  }
  let last: string | undefined;
  let previous = "";
  let order = 0;
  async function read(
    status: "working" | "blocked",
    neighbor: boolean,
    processNumber = 1,
    evidence: Evidence = "normal",
  ) {
    sessions.startInventory();
    const target = identify(0, status, processNumber, evidence);
    const other = neighbor ? identify(1, "idle", 9, "normal") : undefined;
    const sample = (id: NonNullable<typeof target>, state: "idle" | "blocked" | "working") => ({
      ...id,
      provider: provider as "herdr" | "herdr-core",
      agentType: "codex" as const,
      status: state,
    });
    const inventory = [
      ...(target ? [sample(target, status)] : []),
      ...(other ? [sample(other, "idle")] : []),
    ];
    const ids = inventory.map((r) => r.agentSessionId).join(",");
    if (last !== ids) delivery.inventoryChanged();
    last = ids;
    const changes =
      target && previous !== status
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
    previous = target ? status : "";
    await delivery.deliver(approval, changes, inventory, signal, () => true);
    return target?.agentSessionId ?? "";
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
