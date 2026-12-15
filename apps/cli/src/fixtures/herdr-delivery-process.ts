import { HerdrConnector } from "../herdr-connector.ts";
import type { HerdrDestination } from "../herdr-delivery.ts";

const [directory, endpoint] = process.argv.slice(2);
let connector: HerdrConnector | undefined;
process.on("message", async (message: HerdrDestination | "stop") => {
  try {
    if (message === "stop") {
      connector!.stop();
      await connector!.close();
      process.send?.("stopped");
    } else {
      connector = new HerdrConnector(directory!, { destination: message, limits: { count: 1 } });
      connector.approve({ endpoint: endpoint!, scope: "session" });
      await connector.start();
      process.send?.("started");
    }
  } catch {
    process.send?.("error");
  }
});
