import type { Client } from "pg";

/** Stop on idle connection errors as well as errors from connect and query. */
export async function withGuardedClient<T>(
  client: Client,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const connectionLost = new Promise<never>((_, reject) => {
    client.on("error", () => {
      controller.abort();
      reject(new Error("Database connection failed."));
    });
  });
  async function run() {
    await client.connect();
    controller.signal.throwIfAborted();
    return operation(controller.signal);
  }
  try {
    return await Promise.race([connectionLost, run()]);
  } finally {
    controller.abort();
    await client.end();
  }
}
