import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import { Client } from "pg";
import { withGuardedClient } from "./guarded-pg-client.ts";
import { identifier } from "./app-db-role.ts";
import {
  productionDatabase,
  productionDatabaseUrl,
  productionRoles,
} from "../src/lib/env/production.ts";

async function manifest(db: Client) {
  const { rows: tables } = await db.query<{ name: string }>(`
    SELECT c.relname AS name FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
    ORDER BY c.relname COLLATE "C"`);
  const counts = [];
  for (const { name } of tables) {
    const { rows } = await db.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM ONLY public.${identifier(name)}`,
    );
    counts.push([name, rows[0]!.count]);
  }
  const { rows: migrations } = await db.query<{
    name: string;
    checksum: string;
    finished: boolean;
  }>(`
    SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished
    FROM public."_prisma_migrations" WHERE rolled_back_at IS NULL
    ORDER BY migration_name COLLATE "C", id COLLATE "C"`);
  if (migrations.length === 0 || migrations.some((row) => !row.finished)) {
    throw new Error("incomplete_migrations");
  }
  return { counts, migrations };
}

function waitForChild(child: ReturnType<typeof spawn>) {
  return new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error("backup_command_failed")),
    );
  });
}

// Native Bech32 recipients encode 1216 bytes (hybrid) or 32 bytes (X25519).
// The age CLI checks the checksum and the public key.
export function isBackupRecipient(value: string | undefined): value is string {
  return (
    !!value &&
    /^age1(?:pq1[023456789acdefghjklmnpqrstuvwxyz]{1952}|[023456789acdefghjklmnpqrstuvwxyz]{58})$/.test(
      value,
    )
  );
}

export async function encrypt(
  input: Readable,
  recipient: string,
  file: string,
  signal: AbortSignal,
) {
  const age = spawn("age", ["--encrypt", "--recipient", recipient, "--output", file], {
    signal,
    stdio: ["pipe", "ignore", "ignore"],
  });
  await Promise.all([waitForChild(age), pipeline(input, age.stdin)]);
}

async function backup(url: URL, recipient: string, directory: string) {
  const db = new Client({ connectionString: url.href, connectionTimeoutMillis: 10_000 });
  await withGuardedClient(db, async (signal) => {
    await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const {
      rows: [source],
    } = await db.query<{ snapshot: string; valid: boolean }>(
      `SELECT pg_export_snapshot() AS snapshot,
        current_user = $1 AND current_database() = $2 AS valid`,
      [productionRoles.backup, productionDatabase],
    );
    if (!source?.valid) throw new Error("invalid_backup_target");
    const data = await manifest(db);
    const dump = spawn(
      "pg_dump",
      [
        "--format=custom",
        "--schema=public",
        "--no-owner",
        "--no-acl",
        "--lock-wait-timeout=10s",
        "--snapshot",
        source.snapshot,
      ],
      {
        signal,
        env: {
          NODE_ENV: process.env.NODE_ENV ?? "production",
          PATH: process.env.PATH,
          PGHOST: url.hostname,
          PGPORT: "5432",
          PGUSER: productionRoles.backup,
          PGPASSWORD: decodeURIComponent(url.password),
          PGDATABASE: productionDatabase,
          PGSSLMODE: "verify-full",
          PGSSLROOTCERT: "system",
          PGCONNECT_TIMEOUT: "10",
          PGOPTIONS: "-c default_transaction_read_only=on",
          PGCHANNELBINDING: url.searchParams.get("channel_binding") ?? "prefer",
        },
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    await Promise.all([
      waitForChild(dump),
      encrypt(dump.stdout, recipient, join(directory, "database.dump.age"), signal),
    ]);
    await encrypt(
      Readable.from([JSON.stringify(data)]),
      recipient,
      join(directory, "manifest.json.age"),
      signal,
    );
  });
  console.log("Created the encrypted production archive and manifest.");
}

async function checkRestore(socket: string) {
  // Use only the private Unix socket that the restore script creates.
  const db = new Client({
    host: socket,
    user: "restore_owner",
    database: "restore_test",
    port: 5432,
    ssl: false,
  });
  await withGuardedClient(db, async () => {
    const actual = await manifest(db);
    const expected = JSON.parse(await text(process.stdin));
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error("manifest_mismatch");
    const directory = join(import.meta.dirname, "../prisma/migrations");
    const names = (await readdir(directory, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    for (const [index, migration] of actual.migrations.entries()) {
      if (migration.name !== names[index]) throw new Error("migration_order_mismatch");
      const sql = await readFile(join(directory, migration.name, "migration.sql"));
      if (createHash("sha256").update(sql).digest("hex") !== migration.checksum) {
        throw new Error("migration_checksum_mismatch");
      }
    }
  });
  console.log("Restore test passed. Table counts and migration checksums match.");
}

async function main() {
  const [mode, directory] = process.argv.slice(2);
  if (mode === "check-restore" && directory?.startsWith("/")) return checkRestore(directory);
  const recipient = process.env.PRODUCTION_BACKUP_RECIPIENT;
  if (!isBackupRecipient(recipient)) {
    console.error(
      "::error::Set PRODUCTION_BACKUP_RECIPIENT to one post-quantum or X25519 age recipient without whitespace.",
    );
    process.exitCode = 1;
    return;
  }
  const url = productionDatabaseUrl(
    process.env.NEON_PRODUCTION_BACKUP_URL,
    "backup",
    process.env.PRODUCTION_DB_ENDPOINT,
  );
  if (!url || !directory || mode !== "backup") {
    console.error(
      "::error::Set NEON_PRODUCTION_BACKUP_URL to the direct read-only URL for PRODUCTION_DB_ENDPOINT.",
    );
    process.exitCode = 1;
    return;
  }
  await backup(url, recipient, directory);
}

if (import.meta.main) {
  main().catch(() => {
    console.error(
      "::error::Backup or restore verification failed. Check the database roles, migration ledger, PostgreSQL tools and age key.",
    );
    process.exitCode = 1;
  });
}
