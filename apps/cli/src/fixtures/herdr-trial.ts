import { randomUUID } from "node:crypto";
import { join } from "node:path";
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
) {
  const state = new HerdrLocalState(directory, clock.now, {}, "herdr-core");
  const approval =
    state.approval() ?? state.approve({ endpoint: join(directory, "fake.sock"), scope: "session" });
  const key = Sessions.approve(state, bindingFor(server, deviceId), "herdr-core");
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
  await delivery.prepare(approval, "herdr-core", signal);
  const save = state.writeSessions.bind(state);
  let writes = 0;
  state.writeSessions = (...args) => {
    save(...args);
    if (++writes === control.stopAt) throw new Error("HERDR_LOCAL_STATE_UNAVAILABLE");
  };
  const sessions = delivery.sessions!;
  const firstSlot = sessions.terminal("one");
  const otherSlot = sessions.terminal("two");
  let last = "";
  let previous = "";
  let order = 0;
  async function read(status: "working" | "blocked", neighbor: boolean, processNumber = 1) {
    sessions.startInventory();
    const inventory = [firstSlot, ...(neighbor ? [otherSlot] : [])].map((slot, index) => {
      const proof = sessions.identify({
        slot,
        session: index ? "second" : String(processNumber),
        agentType: "codex",
        since: new Date(clock.now()).toISOString(),
      });
      return {
        ...proof,
        provider: "herdr-core" as const,
        agentType: "codex" as const,
        status: index ? ("idle" as const) : status,
      };
    });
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
