import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { databaseIdentity } from "../prisma/db-target-guard.ts";
import { withUtcDatabaseUrl } from "../prisma/postgres-time-zone.ts";
import { withGuardedClient } from "./guarded-pg-client.ts";

export async function changePlatformRole({
  url,
  confirmTarget,
  email,
  role,
  apply,
}: {
  url: string;
  confirmTarget: string | undefined;
  email: string;
  role: "ADMIN" | "USER";
  apply: boolean;
}) {
  email = email.trim().toLowerCase();
  if (!email || email.length > 254 || !email.includes("@") || /[\s\u0000]/.test(email)) {
    throw new Error();
  }
  const { host, port, database, user } = databaseIdentity(url);
  const targetHost = host.includes(":") ? `[${host}]` : host;
  if (!user || confirmTarget !== `${targetHost}:${port}/${database}`) {
    throw new Error();
  }

  const client = new Client({
    connectionString: withUtcDatabaseUrl(url),
    connectionTimeoutMillis: 5_000,
    query_timeout: 10_000,
  });
  return withGuardedClient(client, async () => {
    await client.query(apply ? "BEGIN" : "BEGIN READ ONLY");
    const connected = await client.query<{ database: string }>(
      "SELECT current_database() AS database",
    );
    if (connected.rows[0]?.database !== database) throw new Error();

    const { rows } = await client.query<{ id: string; platformRole: "ADMIN" | "USER" }>(
      `SELECT id, "platformRole" FROM public."User" WHERE lower(email) = $1 LIMIT 2${apply ? " FOR NO KEY UPDATE" : ""}`,
      [email],
    );
    const account = rows[0];
    if (rows.length !== 1 || !account) throw new Error();
    let auditId: string | undefined;
    if (apply && account.platformRole !== role) {
      auditId = randomUUID();
      await client.query(
        'UPDATE public."User" SET "platformRole" = $1, "updatedAt" = clock_timestamp() WHERE id = $2',
        [role, account.id],
      );
      await client.query(
        `INSERT INTO public."PlatformAuditEvent"
         (id, "targetUserId", action, "previousRole", "newRole", "createdAt")
         VALUES ($1, $2, 'ROLE_CHANGED', $3, $4, clock_timestamp())`,
        [auditId, account.id, account.platformRole, role],
      );
    }
    await client.query("COMMIT");
    return { userId: account.id, ...(auditId ? { auditId } : {}) };
  });
}
