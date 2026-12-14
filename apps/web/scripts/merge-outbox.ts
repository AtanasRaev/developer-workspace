import { Client } from "pg";
import {
  assertConnectedToTestDatabase,
  assertTestDatabaseUrl,
  databaseIdentity,
} from "../prisma/db-target-guard.ts";
import {
  processMergeOutboxBatch,
  requeueMergeOutboxEvent,
} from "../src/modules/github-repositories/merge-outbox.ts";

async function readReason() {
  let reason = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin) {
    reason += chunk;
    if (reason.length > 2002) throw new Error("invalid_reason");
  }
  reason = reason.trim();
  if ([...reason].length < 1 || [...reason].length > 500 || /[\p{Cc}]/u.test(reason)) {
    throw new Error("invalid_reason");
  }
  return reason;
}

async function main(args: string[]) {
  const requeue =
    args.length === 2 &&
    args[0] === "--requeue" &&
    /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(args[1]!);
  if (args.length && !requeue) {
    process.stderr.write(
      "Use outbox:merge or outbox:merge --requeue EVENT_ID with a reason on stdin.\n",
    );
    return 1;
  }
  const env = process.env;
  const url = assertTestDatabaseUrl(env.TEST_DATABASE_URL, [env.DATABASE_URL, env.DIRECT_URL]);
  const { host } = databaseIdentity(url);
  const query = [...new URL(url).searchParams];
  if (
    !["127.0.0.1", "::1"].includes(host) ||
    query.some(([name, value]) => name !== "sslmode" || value !== "disable") ||
    query.length > 1
  ) {
    throw new Error("invalid_local_database");
  }

  const reason = requeue ? await readReason() : null;
  const db = new Client({
    connectionString: url,
    connectionTimeoutMillis: 2500,
    statement_timeout: 5000,
    options: "-c search_path=pg_catalog",
  });
  try {
    await db.connect();
    const { rows } = await db.query<{ name: string }>("SELECT current_database() AS name");
    assertConnectedToTestDatabase(rows[0]!.name);
    if (reason !== null) {
      const requeued = await requeueMergeOutboxEvent(db, args[1]!, reason);
      process.stdout.write(requeued ? "Event requeued.\n" : "No terminal event found.\n");
      return requeued ? 0 : 1;
    }

    const { selected, delivered, unhealthy } = await processMergeOutboxBatch(db);
    process.stdout.write(`Selected ${selected} events. Delivered ${delivered} events.\n`);
    if (unhealthy) process.stderr.write("Terminal or delayed merge events require attention.\n");
    return unhealthy ? 1 : 0;
  } finally {
    await db.end();
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch {
  process.stderr.write(
    "Merge outbox command failed. Check the local database and command inputs.\n",
  );
  process.exitCode = 1;
}
