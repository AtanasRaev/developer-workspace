import { HerdrConnector } from "../herdr-connector.ts";

const [directory, endpoint] = process.argv.slice(2);
const connector = new HerdrConnector(directory!);
connector.approve({ endpoint: endpoint!, scope: "session" });

process.on("message", async (message) => {
  try {
    if (message === "start") await connector.start();
    else if (message === "close") await connector.close();
    process.send?.({ health: connector.health });
  } catch (error) {
    process.send?.({ health: connector.health, error: (error as Error).message });
  }
});
