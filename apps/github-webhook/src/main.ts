import { createReceiverDatabase, receiverDatabaseConfig } from "./database.ts";
import { appRoute, createWebhookServer } from "./receiver.ts";

try {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (secret && !/^[A-Za-z0-9_-]{43,128}$/.test(secret)) throw new Error("invalid_configuration");
  const port = Number(process.env.GITHUB_WEBHOOK_PORT ?? "3097");
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new Error("invalid_configuration");
  const db = createReceiverDatabase(
    receiverDatabaseConfig(process.env.GITHUB_WEBHOOK_DATABASE_URL),
    process.env.GITHUB_WEBHOOK_DATABASE_SCHEMA ?? "devws_webhook",
  );
  const app = appRoute(process.env, db.recheck);
  const appConfigured =
    process.env.GITHUB_APP_ID !== undefined || process.env.GITHUB_APP_WEBHOOK_SECRET !== undefined;
  if (!app && (appConfigured || !secret)) throw new Error("invalid_configuration");
  const server = createWebhookServer({
    app,
    secret: secret ? Buffer.from(secret) : undefined,
    ingest: db.ingest,
    trustProxy: process.env.GITHUB_WEBHOOK_TRUSTED_PROXY === "1",
  });
  server.maxConnections = 32;
  server.once("error", () => {
    process.exitCode = 1;
    void db.end();
  });
  let closing = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      if (closing) return;
      closing = true;
      server.close(() => void db.end());
      server.closeAllConnections();
    });
  }
  server.listen(port, "127.0.0.1");
} catch {
  console.error("invalid_configuration");
  process.exitCode = 1;
}
