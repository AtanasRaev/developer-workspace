import { HerdrConnector } from "../herdr-connector.ts";
import type { LocalObservation } from "../herdr-hooks.ts";
import type { HerdrDestination } from "../herdr-delivery.ts";

const [directory, endpoint, hooks] = process.argv.slice(2);
let connector: HerdrConnector | undefined;
process.on(
  "message",
  async (message: HerdrDestination | ({ kind: "agent_observed" } & LocalObservation) | "stop") => {
    try {
      if (message === "stop") {
        connector!.stop();
        await connector!.finished();
        await connector!.close();
        process.send?.("stopped");
      } else if ("kind" in message) {
        process.send?.(await connector!.observeHook(message));
      } else {
        connector = new HerdrConnector(directory!, {
          destination: message,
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
