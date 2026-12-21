import { HerdrConnector } from "../herdr-connector.ts";
import type { LocalObservation } from "../herdr-hooks.ts";
import type { HerdrDestination } from "../herdr-delivery.ts";
import { manualClock } from "./herdr-manual-clock.ts";

const [directory, endpoint, hooks, reference] = process.argv.slice(2);
const clock = reference === undefined ? undefined : manualClock(Number(reference));
type ClockCommand = { kind: "clock"; advance?: number; jump?: number };
let connector: HerdrConnector | undefined;
process.on(
  "message",
  async (
    message:
      HerdrDestination | ({ kind: "agent_observed" } & LocalObservation) | ClockCommand | "stop",
  ) => {
    try {
      if (message === "stop") {
        connector!.stop();
        await connector!.finished();
        await connector!.close();
        process.send?.("stopped");
      } else if ("kind" in message) {
        if (message.kind === "clock") {
          if (message.advance !== undefined) clock!.advance(message.advance);
          if (message.jump !== undefined) clock!.jump(message.jump);
          process.send?.(clock!.waits());
        } else {
          process.send?.(await connector!.observeHook(message));
        }
      } else {
        connector = new HerdrConnector(directory!, {
          destination: message,
          clock,
          limits: { count: 1 },
          shareHooks: hooks === "--hooks",
        });
        connector.approve({ endpoint: endpoint!, scope: "session" });
        await connector.start();
        process.send?.("started");
      }
    } catch {
      process.send?.("error");
    }
  },
);
