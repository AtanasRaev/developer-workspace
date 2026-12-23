import { teamProvider, teamConnection, completed } from "../setup/github-team-items";
import {
  createCompletedSessionAssociation,
  listCompletedTimerSessions,
} from "@/modules/github-repositories/completed-sessions";
import { transferTeamOwnership } from "@/modules/workspaces/members";
import { signedAccessEvent } from "../setup/github-access-event";
import { createTeamWorkspace } from "../setup/users";
import { spawnSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@/generated/prisma/client";
import {
  processMergeOutboxBatch,
  requeueMergeOutboxEvent,
} from "@/modules/github-repositories/merge-outbox";
import { getDb, poolConfig } from "@/lib/db";
import { READINESS_SQL } from "@/lib/readiness-sql";
import { assertConnectedToTestDatabase, databaseIdentity } from "../../prisma/db-target-guard";
import { webhookRoleOperation } from "../../scripts/webhook-db-roles";
import {
  createReceiverDatabase,
  receiverDatabaseConfig,
} from "../../../github-webhook/src/database";
import { createVercelWebhookHandler } from "../../../github-webhook/src/vercel";
import { savedConnection, sharingConfirmation } from "../fixtures/github-connection";
import { loopbackTestUrl } from "../setup/integration";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();
const binding = "a".repeat(64);
const digest = "b".repeat(64);
const otherDigest = "c".repeat(64);
const mergedAt = new Date("2026-02-01T10:11:12.000Z");
const differentMergeTime = new Date("2026-02-01T10:11:13.000Z");
const routine = "devws_webhook.github_webhook_ingest";
let receiverPool: Pool;
let runtimeUrl: string;
let receiverUrl: string;
async function observeReadiness(operator: Client, runtime: Client) {
  const { rows: runtimeRows } = await runtime.query<{ pid: number }>(
    "SELECT pg_backend_pid() AS pid",
  );
  const { pid } = runtimeRows[0]!;
  const { rows: readinessRows } = await runtime.query<{ utc: boolean }>(READINESS_SQL);
  expect(readinessRows[0]?.utc).toBe(true);
  const { rows } = await operator.query<{ queryStartedAt: string }>(
    `SELECT to_char(query_start AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "queryStartedAt"
    FROM pg_stat_activity WHERE pid = $1`,
    [pid],
  );
  return { pid, queryStartedAt: rows[0]!.queryStartedAt };
}

const disconnect = `UPDATE "ProjectGitHubRepository"
  SET "binding" = NULL, "repositoryId" = NULL, "name" = NULL, "url" = NULL, "verifiedAt" = NULL,
      "revision" = "revision" + 1
  WHERE "projectId" = $1 AND "workspaceId" = $2`;

beforeAll(async () => {
  const identity = databaseIdentity(process.env.TEST_DATABASE_URL!);
  if (!["localhost", "127.0.0.1", "::1"].includes(identity.host)) {
    throw new Error("Webhook role tests require an isolated loopback PostgreSQL cluster.");
  }
  const { connection } = await connectToTestDatabase();
  try {
    const target = loopbackTestUrl(connection);
    // PUBLIC can execute a new routine by default. Provisioning must fail before
    // committing role changes when it encounters any unreviewed callable routine.
    await connection.query(
      "CREATE FUNCTION public.unexpected_webhook_test() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
    );
    try {
      await expect(
        webhookRoleOperation(connection, identity.database, "provision"),
      ).rejects.toThrow("unsafe_callable_routines");
    } finally {
      await connection.query("DROP FUNCTION public.unexpected_webhook_test()");
    }
    await webhookRoleOperation(connection, identity.database, "provision");
    await webhookRoleOperation(connection, identity.database, "provision");
    for (const role of ["devws_app_runtime", "devws_webhook_receiver"]) {
      const password = randomBytes(24).toString("hex");
      await connection.query(`ALTER ROLE ${role} PASSWORD '${password}'`);
      const url = new URL(target);
      url.username = role;
      url.password = password;
      if (role === "devws_app_runtime") runtimeUrl = url.toString();
      else receiverUrl = url.toString();
    }
    // Install must remove direct default grants as well as the normal PUBLIC default.
    await connection.query(`SET ROLE devws_webhook_owner;
      ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO devws_app_runtime;
      RESET ROLE`);
    const runtime = new Client(poolConfig(runtimeUrl));
    try {
      await runtime.connect();
      const evidence = await observeReadiness(connection, runtime);
      await connection.query(
        'REVOKE SELECT ON public."GitHubPullRequestMerge" FROM devws_app_runtime',
      );
      try {
        await expect(
          webhookRoleOperation(connection, identity.database, "install", evidence),
        ).rejects.toThrow("unexpected_table_privileges");
        const { rows } = await connection.query(
          "SELECT to_regnamespace('devws_webhook') IS NULL AS absent",
        );
        expect(rows).toEqual([{ absent: true }]);
      } finally {
        await connection.query(
          'GRANT SELECT ON public."GitHubPullRequestMerge" TO devws_app_runtime',
        );
      }
      await expect(
        webhookRoleOperation(connection, identity.database, "check", undefined, "app"),
      ).rejects.toThrow("unsafe_webhook_privileges");
      await webhookRoleOperation(connection, identity.database, "install", evidence, "app");
      // The merge function needs accessLost. The pilot alone needs binding.
      const { rows } = await connection.query(`SELECT
        has_column_privilege('devws_webhook_owner','public."ProjectGitHubRepository"','accessLost','SELECT') AS loss,
        has_column_privilege('devws_webhook_owner','public."ProjectGitHubRepository"','binding','SELECT') AS binding`);
      expect(rows).toEqual([{ loss: true, binding: false }]);
      await webhookRoleOperation(connection, identity.database, "install", evidence);
      expect(await webhookRoleOperation(connection, identity.database, "check", evidence)).toBe(
        false,
      );
    } finally {
      await runtime.end();
      await connection.query(`SET ROLE devws_webhook_owner;
        ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM devws_app_runtime;
        RESET ROLE`);
    }
    expect(
      await webhookRoleOperation(connection, identity.database, "check", undefined, "app"),
    ).toBe(false);
    await webhookRoleOperation(connection, identity.database, "enable");
    receiverPool = new Pool(poolConfig(receiverUrl));
  } finally {
    await connection.end();
  }
});

it("requires fresh runtime evidence and disabled execution for the catalog check", async () => {
  const target = databaseIdentity(process.env.TEST_DATABASE_URL!);
  const { connection: operator } = await connectToTestDatabase();
  const runtime = new Client(poolConfig(runtimeUrl));
  const receiver = new Client(poolConfig(receiverUrl));
  try {
    await runtime.connect();
    await receiver.connect();
    const evidence = await observeReadiness(operator, runtime);
    const otherRole = await observeReadiness(operator, receiver);
    const check = (observation = evidence) =>
      webhookRoleOperation(operator, target.database, "check", observation);
    await expect(check(otherRole)).rejects.toThrow("runtime_evidence_not_observed");
    await expect(
      check({ ...evidence, queryStartedAt: "2000-01-01T00:00:00.000000Z" }),
    ).rejects.toThrow("runtime_evidence_not_observed");
    await expect(check()).rejects.toThrow("unsafe_webhook_privileges");
    await expect(
      webhookRoleOperation(operator, target.database, "enable", evidence),
    ).rejects.toThrow("invalid_catalog_evidence");
    await webhookRoleOperation(operator, target.database, "disable");
    try {
      expect(await check()).toBe(false);
      await operator.query('GRANT TRUNCATE ON public."Project" TO devws_app_runtime');
      try {
        await expect(check()).rejects.toThrow("unexpected_table_privileges");
      } finally {
        await operator.query('REVOKE TRUNCATE ON public."Project" FROM devws_app_runtime');
      }
      await runtime.query("SELECT 2");
      await expect(check()).rejects.toThrow("runtime_evidence_not_observed");
    } finally {
      await webhookRoleOperation(operator, target.database, "enable");
    }
  } finally {
    await receiver.end();
    await runtime.end();
    await operator.end();
  }
});

it("updates only a disabled pilot with catalog evidence and preserves it on App install", async () => {
  const { connection } = await connectToTestDatabase();
  const target = databaseIdentity(process.env.TEST_DATABASE_URL!).database;
  const runtime = new Client(poolConfig(runtimeUrl));
  try {
    await runtime.connect();
    const evidence = await observeReadiness(connection, runtime);
    const install = (kind: "pilot" | "app") =>
      webhookRoleOperation(connection, target, "install", evidence, kind);
    const pilot = async () => {
      const { rows } = await connection.query(
        `SELECT prosrc, proacl FROM pg_proc WHERE oid = '${routine}'::regproc`,
      );
      return rows[0];
    };
    // Before G3 part 2 the pilot had neither the predicate nor the column grant.
    const sql = await readFile("prisma/webhook/ingest.sql", "utf8");
    await connection.query(sql.replace(' AND a."connectionId" IS NULL', ""));
    await connection.query(
      'REVOKE SELECT ("connectionId") ON "CompletedTimerSessionPullRequest" FROM devws_webhook_owner',
    );
    const old = await pilot();
    await expect(install("app")).rejects.toThrow("unexpected_table_privileges");
    await expect(install("pilot")).rejects.toThrow("receiver_execution_enabled");
    expect(await pilot()).toEqual(old);
    await expect(webhookRoleOperation(connection, target, "check")).rejects.toThrow(
      "unexpected_table_privileges",
    );
    await webhookRoleOperation(connection, target, "disable");
    await install("pilot");
    expect((await pilot()).prosrc).toContain('a."connectionId" IS NULL');
    expect(await webhookRoleOperation(connection, target, "check", evidence)).toBe(false);
    await webhookRoleOperation(connection, target, "enable");
    const updated = await pilot();
    await connection.query("ALTER SCHEMA devws_webhook OWNER TO devws_app_runtime");
    try {
      await expect(install("app")).rejects.toThrow("unexpected_webhook_schema_owner");
    } finally {
      await connection.query("ALTER SCHEMA devws_webhook OWNER TO CURRENT_USER");
    }
    expect(await webhookRoleOperation(connection, target, "check", undefined, "app")).toBe(false);
    await install("app");
    const app = (action: "enable" | "disable" | "check") =>
      webhookRoleOperation(connection, target, action, undefined, "app");
    await app("enable");
    await connection.query("DROP FUNCTION devws_webhook.github_webhook_merge");
    await expect(app("check")).rejects.toThrow("unsafe_webhook_privileges");
    await expect(install("app")).rejects.toThrow("receiver_execution_enabled");
    await app("disable");
    await install("app");
    await connection.query(
      "SET ROLE devws_webhook_owner; GRANT EXECUTE ON FUNCTION devws_webhook.github_webhook_merge TO devws_webhook_receiver; RESET ROLE",
    );
    await expect(app("check")).rejects.toThrow("unsafe_webhook_privileges");
    await expect(install("app")).rejects.toThrow("receiver_execution_enabled");
    await app("disable");
    expect(await webhookRoleOperation(connection, target, "check", evidence, "app")).toBe(false);
    expect(await webhookRoleOperation(connection, target, "check")).toBe(true);
    expect(await pilot()).toEqual(updated);
  } finally {
    await runtime.end();
    await connection.end();
  }
});

beforeEach(() => resetTestDatabase(db));
afterAll(async () => {
  await receiverPool?.end();
  await db.$disconnect();
});

async function connectedProject() {
  const key = randomUUID();
  const user = await db.user.create({
    data: { name: "Synthetic webhook owner", email: `${key}@example.com` },
  });
  const workspace = await db.workspace.create({
    data: {
      name: "Synthetic Personal",
      slug: `test-${key}`,
      ownerId: user.id,
      type: "PERSONAL",
      members: { create: { userId: user.id, role: "OWNER" } },
    },
  });
  const project = await connectProject(workspace.id);
  const scope = { workspaceId: workspace.id, projectId: project.id };
  await linkPullRequest(scope, 7n);
  return { ...scope, userId: user.id };
}

async function connectProject(workspaceId: string) {
  const project = await db.project.create({
    data: {
      name: "Synthetic webhook project",
      workspaceId,
      creationKey: randomUUID(),
      githubRepository: {
        create: {
          revision: 1,
          repositoryId: "44",
          binding,
          name: "TestOwner/TestRepo",
          url: "https://github.com/TestOwner/TestRepo",
          verifiedAt: mergedAt,
        },
      },
    },
  });
  return project;
}

async function linkPullRequest(
  { workspaceId, projectId }: { workspaceId: string; projectId: string },
  number: bigint,
) {
  const startRequestKey = randomUUID();
  await db.projectTimerRequest.create({
    data: {
      workspaceId,
      projectId,
      requestKey: startRequestKey,
      action: "start",
      inputRevision: 0,
    },
  });
  const session = await db.completedTimerSession.create({
    data: { workspaceId, projectId, startRequestKey, stoppedAt: mergedAt },
  });
  return db.completedTimerSessionPullRequest.create({
    data: {
      workspaceId,
      projectId,
      sessionId: session.id,
      repositoryId: "44",
      repositoryName: "TestOwner/TestRepo",
      number,
      connectionRevision: 1,
      creationKey: randomUUID(),
    },
  });
}

async function bindWorkspace(workspaceId: string) {
  await db.$executeRaw`
    INSERT INTO "GitHubWebhookBinding"
      ("workspaceId", "installationId", "repositoryId", "accountId", "binding")
    VALUES (${workspaceId}::uuid, '22', '44', '33', ${binding})
  `;
}

function delivery(
  overrides: Partial<{
    id: string;
    digest: string;
    installation: string;
    repository: string;
    owner: string;
    number: bigint;
    mergedAt: Date;
  }> = {},
) {
  return {
    id: randomUUID(),
    digest,
    installation: "22",
    repository: "44",
    owner: "33",
    number: 7n,
    mergedAt,
    ...overrides,
  };
}

async function ingest(input: ReturnType<typeof delivery>, client?: Prisma.TransactionClient) {
  if (client) {
    await client.$executeRaw`SET LOCAL ROLE devws_webhook_owner`;
    const [row] = await client.$queryRaw<{ result: string }[]>`
      SELECT devws_webhook.github_webhook_ingest(
        ${input.id}::uuid, ${input.digest}::text, ${input.installation}::text,
        ${input.repository}::text, ${input.owner}::text, ${input.number}::bigint,
        ${input.mergedAt}::timestamptz
      ) AS result`;
    await client.$executeRaw`RESET ROLE`;
    return row?.result;
  }
  const result = await receiverPool.query<{ result: string }>(
    `SELECT ${routine}($1::uuid, $2::text, $3::text, $4::text, $5::text, $6::bigint, $7::timestamptz) AS result`,
    [
      input.id,
      input.digest,
      input.installation,
      input.repository,
      input.owner,
      input.number,
      input.mergedAt,
    ],
  );
  return result.rows[0]?.result;
}

async function receipts() {
  return db.$queryRaw<{ deliveryId: string; workspaceId: string; bodyDigest: string }[]>`
    SELECT "deliveryId", "workspaceId", "bodyDigest" FROM "GitHubWebhookDelivery"
    ORDER BY "deliveryId"
  `;
}

it("handles signed Vercel deliveries with the restricted receiver and refuses app credentials", async () => {
  const target = await connectedProject();
  await bindWorkspace(target.workspaceId);
  const repository = { id: 44, owner: { id: 33 } };
  const body = JSON.stringify({
    action: "closed",
    installation: { id: 22 },
    repository,
    number: 7,
    pull_request: {
      number: 7,
      state: "closed",
      merged: true,
      merged_at: "2026-02-01T10:11:12Z",
      base: { repo: repository },
    },
  });
  const secret = randomBytes(32);
  const id = randomUUID();
  function request(deliveryId = id) {
    return new Request("https://receiver.example/api/github/webhook", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-github-event": "pull_request",
        "x-github-delivery": deliveryId,
        "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
      },
    });
  }
  function adapter(raw: string) {
    const database = createReceiverDatabase(receiverDatabaseConfig(raw), "devws_webhook");
    return {
      fetch: createVercelWebhookHandler(() => ({ secret, ingest: database.ingest })),
      end: database.end,
    };
  }
  const receiver = adapter(receiverUrl);
  const app = adapter(runtimeUrl);
  try {
    const refused = await app.fetch(request());
    expect(refused.status).toBe(503);
    expect(await refused.json()).toEqual({ outcome: "temporarily_unavailable" });
    expect(await receipts()).toEqual([]);
    const { connection: operator } = await connectToTestDatabase();
    try {
      await operator.query(`
        CREATE FUNCTION public.test_reject_outbox_commit() RETURNS trigger LANGUAGE plpgsql
        AS 'BEGIN RAISE EXCEPTION ''synthetic commit failure''; END;';
        CREATE CONSTRAINT TRIGGER test_reject_outbox_commit AFTER INSERT ON public."OutboxEvent"
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.test_reject_outbox_commit();
      `);
      const unconfirmed = await receiver.fetch(request());
      expect(unconfirmed.status).toBe(503);
      expect(await unconfirmed.json()).toEqual({ outcome: "temporarily_unavailable" });
      expect(await receipts()).toEqual([]);
      expect(await db.gitHubPullRequestMerge.count()).toBe(0);
      expect(await db.outboxEvent.count()).toBe(0);
    } finally {
      try {
        await operator.query(`
          DROP TRIGGER IF EXISTS test_reject_outbox_commit ON public."OutboxEvent";
          DROP FUNCTION IF EXISTS public.test_reject_outbox_commit();
        `);
      } finally {
        await operator.end();
      }
    }
    const first = await receiver.fetch(request());
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ outcome: "accepted", marker: "pending" });
    for (const retry of [request(), request(randomUUID())]) {
      const result = await receiver.fetch(retry);
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({ outcome: "duplicate" });
    }
    expect(await receipts()).toMatchObject([{ deliveryId: id }]);
    expect(await db.gitHubPullRequestMerge.count()).toBe(1);
  } finally {
    await Promise.all([receiver.end(), app.end()]);
  }
});

it("uses the trusted binding and scopes a merge to one workspace and project", async () => {
  const other = await connectedProject();
  const target = await connectedProject();
  const original = delivery();
  expect(await ingest(original)).toBe("ignored");
  await bindWorkspace(target.workspaceId);
  for (const change of [{ installation: "922" }, { repository: "944" }, { owner: "933" }]) {
    expect(await ingest({ ...original, ...change })).toBe("ignored");
  }
  expect(await ingest({ ...original, number: 8n })).toBe("ignored");
  await db.projectGitHubRepository.update({
    where: {
      workspaceId_projectId: { workspaceId: target.workspaceId, projectId: target.projectId },
    },
    data: { binding: "d".repeat(64) },
  });
  expect(await ingest(original)).toBe("ignored");
  await db.projectGitHubRepository.update({
    where: {
      workspaceId_projectId: { workspaceId: target.workspaceId, projectId: target.projectId },
    },
    data: { binding, accessLost: true, url: null },
  });
  expect(await ingest(original)).toBe("ignored");
  expect(await receipts()).toEqual([]);
  await db.projectGitHubRepository.update({
    where: {
      workspaceId_projectId: { workspaceId: target.workspaceId, projectId: target.projectId },
    },
    data: { accessLost: false, url: "https://github.com/TestOwner/TestRepo" },
  });
  expect(await ingest(original)).toBe("accepted");
  expect(await db.gitHubPullRequestMerge.findMany()).toMatchObject([
    {
      workspaceId: target.workspaceId,
      projectId: target.projectId,
      repositoryId: "44",
      number: 7n,
      mergedAt,
    },
  ]);
  expect(await db.gitHubPullRequestMerge.count({ where: { workspaceId: other.workspaceId } })).toBe(
    0,
  );
  expect(await receipts()).toEqual([
    { deliveryId: original.id, workspaceId: target.workspaceId, bodyDigest: digest },
  ]);
});

it("deduplicates parallel deliveries and retains the original fact under conflicts", async () => {
  const { workspaceId } = await connectedProject();
  await bindWorkspace(workspaceId);
  const original = delivery();
  expect((await Promise.all([ingest(original), ingest(original)])).sort()).toEqual([
    "accepted",
    "duplicate",
  ]);
  expect(await ingest({ ...original, digest: otherDigest, number: 8n })).toBe("conflict");
  const aliases = Array.from({ length: 8 }, () => delivery({ digest: otherDigest }));
  expect(await Promise.all(aliases.map((alias) => ingest(alias)))).toEqual(
    aliases.map(() => "duplicate"),
  );
  expect(await ingest({ ...aliases[0]!, digest })).toBe("duplicate");
  expect(await ingest(delivery({ mergedAt: differentMergeTime }))).toBe("conflict");
  expect((await receipts()).map((item) => item.deliveryId)).toEqual([original.id]);
  expect(await db.gitHubPullRequestMerge.findMany()).toMatchObject([
    { number: 7n, mergedAt, readyAt: null },
  ]);
  expect(await db.outboxEvent.findMany()).toMatchObject([
    {
      id: expect.stringMatching(
        /^[a-f0-9]{8}-[a-f0-9]{4}-7[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
      ),
      type: "pull_request.merged",
      workspaceId,
      repositoryId: "44",
      number: 7n,
      occurredAt: mergedAt,
      actorId: null,
      version: 1,
    },
  ]);
});

it("reports concurrent conflicting reuse of the first delivery ID", async () => {
  const { workspaceId } = await connectedProject();
  await bindWorkspace(workspaceId);
  const original = delivery();
  const results = await Promise.all([
    ingest(original),
    ingest({ ...original, digest: otherDigest }),
  ]);
  expect(results.sort()).toEqual(["accepted", "conflict"]);
  expect(await db.gitHubPullRequestMerge.count()).toBe(1);
  expect(await receipts()).toHaveLength(1);
});

it("keeps a historical merge in its original project after the repository moves", async () => {
  const scope = await connectedProject();
  await bindWorkspace(scope.workspaceId);
  const original = delivery();
  expect(await ingest(original)).toBe("accepted");
  await db.projectGitHubRepository.update({
    where: {
      workspaceId_projectId: { workspaceId: scope.workspaceId, projectId: scope.projectId },
    },
    data: {
      binding: null,
      repositoryId: null,
      name: null,
      url: null,
      verifiedAt: null,
      revision: { increment: 1 },
    },
  });
  expect(await ingest(original)).toBe("duplicate");
  expect(await ingest({ ...original, digest: otherDigest })).toBe("conflict");
  const current = await connectProject(scope.workspaceId);
  await linkPullRequest({ workspaceId: scope.workspaceId, projectId: current.id }, 7n);
  expect(await ingest(delivery({ digest: otherDigest }))).toBe("duplicate");
  expect(await db.gitHubPullRequestMerge.findMany()).toMatchObject([
    { workspaceId: scope.workspaceId, projectId: scope.projectId, number: 7n, mergedAt },
  ]);
});

it("rolls a receipt and its fact back together and accepts the exact retry", async () => {
  const { workspaceId } = await connectedProject();
  await bindWorkspace(workspaceId);
  const original = delivery();
  const rollback = new Error("Synthetic transaction failure");
  await expect(
    db.$transaction(async (client) => {
      expect(await ingest(original, client)).toBe("accepted");
      throw rollback;
    }),
  ).rejects.toBe(rollback);
  expect(await receipts()).toEqual([]);
  expect(await db.gitHubPullRequestMerge.count()).toBe(0);
  expect(await ingest(original)).toBe("accepted");
  expect(await ingest(original)).toBe("duplicate");
});

it("keeps no receipt when the merge insert fails after the receipt insert", async () => {
  const { workspaceId } = await connectedProject();
  await bindWorkspace(workspaceId);
  const original = delivery();
  const rollback = new Error("Remove synthetic constraint");
  await expect(
    db.$transaction(async (client) => {
      await client.$executeRaw`
        ALTER TABLE "GitHubPullRequestMerge"
        ADD CONSTRAINT "test_webhook_failed_merge_insert" CHECK ("number" <> 7)
      `;
      await client.$executeRaw`SAVEPOINT failed_merge_insert`;
      await expect(ingest(original, client)).rejects.toMatchObject({
        code: "P2010",
        meta: { driverAdapterError: { cause: { code: "23514" } } },
      });
      await client.$executeRaw`ROLLBACK TO SAVEPOINT failed_merge_insert`;
      expect(await client.gitHubWebhookDelivery.count()).toBe(0);
      expect(await client.gitHubPullRequestMerge.count()).toBe(0);
      throw rollback;
    }),
  ).rejects.toBe(rollback);
  expect(await ingest(original)).toBe("accepted");
});

async function connectToTestDatabase() {
  const connection = new Client(poolConfig(process.env.TEST_DATABASE_URL!));
  await connection.connect();
  try {
    const { rows } = await connection.query<{ database: string; pid: number }>(
      "SELECT current_database() AS database, pg_backend_pid() AS pid",
    );
    assertConnectedToTestDatabase(rows[0]!.database);
    return { connection, pid: rows[0]!.pid };
  } catch (error) {
    await connection.end();
    throw error;
  }
}

async function waitForBlock(pid: number) {
  await expect
    .poll(
      async () => {
        const [row] = await db.$queryRaw<{ blocked: boolean }[]>`
            SELECT EXISTS (
              SELECT 1 FROM pg_stat_activity WHERE ${pid}::integer = ANY(pg_blocking_pids(pid))
            ) AS blocked
          `;
        return row?.blocked;
      },
      { interval: 25, timeout: 2_500 },
    )
    .toBe(true);
}

const races = [
  {
    change: "archive",
    update: 'UPDATE "Project" SET "archivedAt" = now() WHERE "id" = $1 AND "workspaceId" = $2',
  },
  {
    change: "disconnect",
    update: disconnect,
  },
  {
    change: "association removal",
    update: `UPDATE "CompletedTimerSessionPullRequest" SET "removedAt" = now()
      WHERE "id" = $1 AND "workspaceId" = $2`,
  },
  {
    change: "owner membership change",
    update: `UPDATE "WorkspaceMember" SET "role" = 'VIEWER'
      WHERE "userId" = $1 AND "workspaceId" = $2`,
  },
  {
    change: "binding change",
    update: `UPDATE "GitHubWebhookBinding" SET "installationId" = '23' WHERE "workspaceId" = $1`,
  },
];

it.each(races)("rechecks access after a concurrent $change", async ({ change, update }) => {
  const { workspaceId, projectId, userId } = await connectedProject();
  const link = await linkPullRequest({ workspaceId, projectId }, 8n);
  await bindWorkspace(workspaceId);
  const original = delivery();
  expect(await ingest(original)).toBe("accepted");
  const { connection, pid } = await connectToTestDatabase();
  let writing: Promise<string | undefined> | undefined;
  try {
    await connection.query("BEGIN");
    if (change === "disconnect" || change === "association removal") {
      await connection.query(
        'SELECT "id" FROM "Project" WHERE "id" = $1 AND "workspaceId" = $2 FOR NO KEY UPDATE',
        [projectId, workspaceId],
      );
    }
    const targetIds: Record<string, string> = {
      "owner membership change": userId,
      "association removal": link.id,
    };
    const parameters =
      change === "binding change" ? [workspaceId] : [targetIds[change] ?? projectId, workspaceId];
    await connection.query(update, parameters);
    writing = ingest(delivery({ number: 8n }));
    await waitForBlock(pid);
    await connection.query("COMMIT");
    expect(await writing).toBe("ignored");
    expect(await ingest(original)).toBe("duplicate");
    expect(await receipts()).toHaveLength(1);
    expect(await db.gitHubPullRequestMerge.findMany()).toMatchObject([{ number: 7n, mergedAt }]);
  } finally {
    await connection.end();
    await Promise.allSettled([writing]);
  }
});

it("keeps the ingest routine private and uses a fixed search path", async () => {
  const [routine] = await db.$queryRaw<
    {
      definer: boolean;
      config: string[];
      publicExecute: boolean;
    }[]
  >`
    SELECT p.prosecdef AS definer, p.proconfig AS config,
      EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
        WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE') AS "publicExecute"
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'devws_webhook' AND p.proname = 'github_webhook_ingest'
  `;
  expect(routine).toMatchObject({ definer: true, publicExecute: false });
  expect(routine?.config).toContainEqual(
    expect.stringMatching(/^search_path=pg_catalog.*pg_temp$/),
  );
});

it("separates the actual runtime and receiver connections from the ingest owner", async () => {
  const { workspaceId, projectId } = await connectedProject();
  await bindWorkspace(workspaceId);
  await db.projectTimer.create({
    data: {
      workspaceId,
      projectId,
      revision: 1,
      runningSince: mergedAt,
      lastTransitionAt: mergedAt,
    },
  });
  const target = databaseIdentity(process.env.TEST_DATABASE_URL!);
  const { connection: operator } = await connectToTestDatabase();
  const runtime = new Client(poolConfig(runtimeUrl));
  const receiver = new Client(poolConfig(receiverUrl));
  const denied = (client: Client, sql: string) =>
    expect(client.query(sql)).rejects.toMatchObject({ code: "42501" });
  const call = (id: string, time: Date | string = mergedAt) =>
    receiver.query<{ result: string }>(
      `SELECT ${routine}($1::uuid, $2::text, '22', '44', '33', 7::bigint, $3::timestamptz) AS result`,
      [id, digest, time],
    );
  try {
    await runtime.connect();
    await receiver.connect();
    for (const client of [runtime, receiver]) {
      await denied(client, "SET ROLE devws_webhook_owner");
      await denied(client, `SET ROLE "${target.user.replaceAll('"', '""')}"`);
      await denied(client, "CREATE SCHEMA webhook_shadow");
      await denied(client, "CREATE TABLE public.webhook_shadow (id integer)");
      await client.query('CREATE TEMP TABLE "ProjectTimer" ("workspaceId" uuid, "projectId" uuid)');
      await denied(client, 'SELECT * FROM public."GitHubWebhookDelivery"');
      await denied(client, 'SELECT * FROM public."GitHubWebhookBinding"');
    }
    const checkOverlap = `SELECT public.time_entry_overlaps_project_timer($1, $2, $3) AS overlaps`;
    const overlapArgs = [workspaceId, mergedAt, differentMergeTime];
    expect((await runtime.query(checkOverlap, overlapArgs)).rows).toEqual([{ overlaps: true }]);
    await expect(receiver.query(checkOverlap, overlapArgs)).rejects.toMatchObject({
      code: "42501",
    });
    await expect(
      runtime.query('UPDATE public."Project" SET "archivedAt" = CURRENT_TIMESTAMP WHERE id = $1', [
        projectId,
      ]),
    ).rejects.toMatchObject({ code: "23514", constraint: "Project_unfinished_timer" });
    const insertTime = `INSERT INTO public."TimeEntry"
      (id, "workspaceId", "projectId", "creationKey", "startsAt", "endsAt", billable, "updatedAt")
      VALUES ($1, $2, $3, $1, $4, $5, true, CURRENT_TIMESTAMP)`;
    await expect(
      runtime.query(insertTime, [
        randomUUID(),
        workspaceId,
        projectId,
        mergedAt,
        differentMergeTime,
      ]),
    ).rejects.toMatchObject({ code: "23514", constraint: "TimeEntry_project_timer_overlap" });
    await runtime.query('CREATE TEMP TABLE "TimeEntry" (LIKE public."TimeEntry")');
    await runtime.query(
      'CREATE TEMP TABLE "TimeEntryPriceSegment" (LIKE public."TimeEntryPriceSegment")',
    );
    await expect(
      runtime.query(insertTime, [
        randomUUID(),
        workspaceId,
        projectId,
        new Date(mergedAt.getTime() - 1_000),
        mergedAt,
      ]),
    ).rejects.toMatchObject({ code: "23514", constraint: "TimeEntry_price_coverage" });
    await denied(runtime, `SELECT ${routine}(NULL,NULL,NULL,NULL,NULL,NULL,NULL)`);
    await denied(runtime, 'INSERT INTO public."GitHubPullRequestMerge" DEFAULT VALUES');
    await runtime.query('SELECT "mergedAt" FROM public."GitHubPullRequestMerge"');
    await denied(receiver, 'SELECT * FROM public."Project"');
    await denied(receiver, 'SELECT * FROM public."GitHubPullRequestMerge"');
    await denied(receiver, 'SELECT * FROM public."GitHubAppPullRequestMerge"');
    await denied(runtime, 'INSERT INTO public."GitHubAppPullRequestMerge" DEFAULT VALUES');
    await runtime.query('SELECT * FROM public."GitHubAppPullRequestMerge"');
    await denied(receiver, 'SELECT "githubLogin" FROM public."ProjectGitHubRepository"');
    await denied(receiver, 'SELECT * FROM public."GitHubConnectionFlow"');
    await runtime.query('SELECT "installationId" FROM public."ProjectGitHubRepository"');
    await denied(receiver, 'SELECT "sharingConfirmedBy" FROM public."ProjectGitHubRepository"');
    await runtime.query(
      'UPDATE public."ProjectGitHubRepository" SET "sharingConfirmedBy" = NULL WHERE false',
    );
    await runtime.query(
      'INSERT INTO public."ProjectGitHubRepository" ("sharingTextVersion") SELECT 1 WHERE false',
    );
    await runtime.query('SELECT "githubLogin", "appId" FROM public."ProjectGitHubRepository"');
    await denied(receiver, 'SELECT * FROM public."GitHubAttachment"');
    await denied(receiver, 'INSERT INTO public."GitHubAttachment" DEFAULT VALUES');
    await denied(receiver, 'SELECT * FROM public."OutboxEvent"');
    await denied(receiver, "SELECT public.merge_outbox_claim()");
    await denied(runtime, "SELECT public.merge_outbox_claim()");
    await denied(runtime, "SELECT public.merge_outbox_requeue(NULL, NULL)");

    expect(await webhookRoleOperation(operator, target.database, "check")).toBe(true);
    const {
      rows: [publicGrants],
    } = await operator.query(`
      SELECT EXISTS (
        SELECT FROM pg_database d
        CROSS JOIN LATERAL aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) g
        WHERE d.datname = current_database() AND g.grantee = 0 AND g.privilege_type = 'TEMPORARY'
      ) AS "temporary", EXISTS (
        SELECT FROM pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) g
        WHERE n.nspname = 'public' AND g.grantee = 0 AND g.privilege_type = 'USAGE'
      ) AS "usage"
    `);
    expect(publicGrants).toEqual({ temporary: true, usage: true });
    for (const [permission, table, role] of [
      ["SELECT", "User", "devws_webhook_owner"],
      ['SELECT ("email")', "User", "devws_webhook_owner"],
      ["TRUNCATE", "Project", "devws_app_runtime"],
    ]) {
      await operator.query(`GRANT ${permission} ON public."${table}" TO ${role}`);
      try {
        await expect(webhookRoleOperation(operator, target.database, "check")).rejects.toThrow(
          "unexpected_table_privileges",
        );
      } finally {
        await operator.query(`REVOKE ${permission} ON public."${table}" FROM ${role}`);
      }
    }
    await operator.query('GRANT SELECT ON public."Project" TO devws_app_runtime WITH GRANT OPTION');
    try {
      await expect(webhookRoleOperation(operator, target.database, "check")).rejects.toThrow(
        "unexpected_table_privileges",
      );
    } finally {
      await operator.query(
        'REVOKE GRANT OPTION FOR SELECT ON public."Project" FROM devws_app_runtime',
      );
    }
    const signature = `${routine}(uuid,text,text,text,text,bigint,timestamptz)`;
    await operator.query(
      `SET ROLE devws_webhook_owner; GRANT EXECUTE ON FUNCTION ${signature} TO PUBLIC; RESET ROLE`,
    );
    try {
      await expect(webhookRoleOperation(operator, target.database, "check")).rejects.toThrow(
        "unsafe_webhook_privileges",
      );
    } finally {
      await operator.query(
        `SET ROLE devws_webhook_owner; REVOKE EXECUTE ON FUNCTION ${signature} FROM PUBLIC; RESET ROLE`,
      );
    }
    await webhookRoleOperation(operator, target.database, "disable");
    expect(await webhookRoleOperation(operator, target.database, "check")).toBe(false);
    await expect(call(randomUUID())).rejects.toMatchObject({ code: "42501" });
    await webhookRoleOperation(operator, target.database, "enable");
    await receiver.query('CREATE TEMP TABLE "ProjectGitHubRepository" (wrong_column integer)');
    await receiver.query("SET search_path = pg_temp, public, pg_catalog");
    const id = randomUUID();
    expect((await call(id, "10000-01-01T00:00:00Z")).rows).toEqual([{ result: "ignored" }]);
    expect((await call(id)).rows).toEqual([{ result: "accepted" }]);
    expect((await call(id)).rows).toEqual([{ result: "duplicate" }]);
  } finally {
    await receiver.end();
    await runtime.end();
    await operator.end();
  }
  expect(await db.gitHubPullRequestMerge.count()).toBe(1);
});

it("reclaims expired leases and counts the final expired attempt as terminal", async () => {
  const { workspaceId } = await connectedProject();
  await bindWorkspace(workspaceId);
  expect(await ingest(delivery())).toBe("accepted");
  const { connection } = await connectToTestDatabase();
  try {
    const first = await connection.query<{ id: string; token: string }>(
      "SELECT * FROM public.merge_outbox_claim()",
    );
    const claim = first.rows[0]!;
    expect(first.rows).toHaveLength(1);
    expect((await connection.query("SELECT * FROM public.merge_outbox_claim()")).rows).toEqual([]);
    await db.outboxEvent.update({
      where: { id: claim.id },
      data: { availableAt: new Date(0), attempts: 8 },
    });
    const final = await connection.query<{ id: string; token: string }>(
      "SELECT * FROM public.merge_outbox_claim()",
    );
    expect(final.rows).toEqual([{ id: claim.id, token: expect.any(String) }]);
    expect(final.rows[0]!.token).not.toBe(claim.token);
    for (const routine of [
      "SELECT public.merge_outbox_process($1::uuid, $2::uuid) AS changed",
      "SELECT public.merge_outbox_retry($1::uuid, $2::uuid) AS changed",
    ]) {
      expect((await connection.query(routine, [claim.id, claim.token])).rows).toEqual([
        { changed: false },
      ]);
    }
    await db.outboxEvent.update({ where: { id: claim.id }, data: { availableAt: new Date(0) } });
    expect(await processMergeOutboxBatch(connection)).toEqual({
      selected: 1,
      delivered: 0,
      unhealthy: true,
    });
    expect(await db.outboxEvent.findUniqueOrThrow({ where: { id: claim.id } })).toMatchObject({
      attempts: 9,
      claimToken: null,
      terminalAt: expect.any(Date),
      failureCode: "lease_expired",
    });
    expect(await db.outboxConsumerCompletion.count()).toBe(0);
  } finally {
    await connection.end();
  }
});

it.each([false, true])(
  "reports delivery before cleanup fails and avoids a second delivery (late: %s)",
  async (late) => {
    const { workspaceId } = await connectedProject();
    await bindWorkspace(workspaceId);
    expect(await ingest(delivery())).toBe("accepted");
    if (late) await db.outboxEvent.updateMany({ data: { createdAt: new Date(0) } });
    const { connection } = await connectToTestDatabase();
    try {
      await connection.query('BEGIN; LOCK TABLE "GitHubConnectionFlow" IN SHARE MODE');
      const target = loopbackTestUrl(connection);
      const run = () =>
        spawnSync(process.execPath, ["scripts/merge-outbox.ts"], {
          encoding: "utf8",
          env: { NODE_ENV: "test", TEST_DATABASE_URL: target },
        });
      const first = run();
      expect(first.stdout).toBe("Selected 1 events. Delivered 1 events.\n");
      expect(first.stderr).toBe(
        (late ? "Terminal or delayed merge events require attention.\n" : "") +
          "GitHub flow cleanup failed.\n",
      );
      expect(first.status).toBe(1);
      await connection.query("ROLLBACK");
      const next = run();
      expect(next.stdout).toBe("Selected 0 events. Delivered 0 events.\n");
      expect(next.stderr).toBe("");
      expect(next.status).toBe(0);
    } finally {
      await connection.end();
    }
    expect(await db.outboxEvent.findMany()).toMatchObject([
      { attempts: 1, deliveredAt: expect.any(Date) },
    ]);
  },
  15000,
);

it("retries failed processing eight times, then replays the same terminal event with an audit record", async () => {
  const { workspaceId } = await connectedProject();
  await bindWorkspace(workspaceId);
  const original = delivery();
  expect(await ingest(original)).toBe("accepted");
  const { id } = await db.outboxEvent.findFirstOrThrow();
  const { connection } = await connectToTestDatabase();
  try {
    await connection.query(`
      ALTER TABLE public."GitHubPullRequestMerge"
      ADD CONSTRAINT test_merge_stays_pending CHECK ("readyAt" IS NULL);
    `);
    for (let attempt = 1; attempt <= 9; attempt++) {
      const result = await processMergeOutboxBatch(connection);
      expect(result).toEqual({ selected: 1, delivered: 0, unhealthy: attempt === 9 });
      const event = await db.outboxEvent.findUniqueOrThrow({ where: { id } });
      expect(event).toMatchObject({
        attempts: attempt,
        failureCode: "processing_failed",
        claimToken: null,
      });
      expect(await db.outboxConsumerCompletion.count()).toBe(0);
      if (attempt < 9) {
        expect(event.terminalAt).toBeNull();
        const { rows } = await connection.query<{ seconds: number }>(
          `
          SELECT extract(epoch FROM "availableAt" - clock_timestamp())::float AS seconds
          FROM public."OutboxEvent" WHERE id = $1::uuid
        `,
          [id],
        );
        const cap = Math.min(3600, 60 * 2 ** (attempt - 1));
        expect(rows[0]!.seconds).toBeGreaterThan(cap / 2 - 5);
        expect(rows[0]!.seconds).toBeLessThanOrEqual(cap);
        expect(await processMergeOutboxBatch(connection)).toEqual({
          selected: 0,
          delivered: 0,
          unhealthy: false,
        });
        await db.outboxEvent.update({ where: { id }, data: { availableAt: new Date(0) } });
      }
    }
    await connection.query(
      'ALTER TABLE public."GitHubPullRequestMerge" DROP CONSTRAINT test_merge_stays_pending',
    );
    expect(await ingest(original)).toBe("duplicate");
    expect(await processMergeOutboxBatch(connection)).toEqual({
      selected: 0,
      delivered: 0,
      unhealthy: true,
    });
    await expect(requeueMergeOutboxEvent(connection, id, " ")).rejects.toMatchObject({
      code: "23514",
    });
    expect(await requeueMergeOutboxEvent(connection, id, "Synthetic cause corrected")).toBe(true);
    expect(await requeueMergeOutboxEvent(connection, id, "Second replay")).toBe(false);
    expect(await db.outboxReplay.findMany()).toMatchObject([
      {
        eventId: id,
        workspaceId,
        reason: "Synthetic cause corrected",
        priorAttempts: 9,
        priorFailureCode: "processing_failed",
        operator: databaseIdentity(process.env.TEST_DATABASE_URL!).user,
      },
    ]);

    await db.outboxEvent.update({ where: { id }, data: { createdAt: new Date(0) } });
    expect(await processMergeOutboxBatch(connection)).toEqual({
      selected: 1,
      delivered: 1,
      unhealthy: true,
    });
    expect(await processMergeOutboxBatch(connection)).toEqual({
      selected: 0,
      delivered: 0,
      unhealthy: false,
    });
    expect(await db.outboxConsumerCompletion.findMany()).toMatchObject([
      { eventId: id, consumer: "merge_marker" },
    ]);
    expect(await db.outboxEvent.findMany()).toMatchObject([
      { id, attempts: 1, deliveredAt: expect.any(Date) },
    ]);
    expect(await db.gitHubPullRequestMerge.findMany()).toMatchObject([
      { number: 7n, mergedAt, readyAt: expect.any(Date) },
    ]);
    expect(await receipts()).toMatchObject([{ deliveryId: original.id }]);
  } finally {
    try {
      await connection.query(
        'ALTER TABLE public."GitHubPullRequestMerge" DROP CONSTRAINT IF EXISTS test_merge_stays_pending',
      );
    } finally {
      await connection.end();
    }
  }
});

it("skips a busy event and selects at most 20 events in one batch", async () => {
  const { workspaceId, projectId } = await connectedProject();
  await db.gitHubPullRequestMerge.createMany({
    data: Array.from({ length: 22 }, (_, index) => ({
      workspaceId,
      projectId,
      repositoryId: "44",
      number: index + 100,
      mergedAt,
    })),
  });
  const first = await connectToTestDatabase();
  const second = await connectToTestDatabase();
  try {
    await first.connection.query("BEGIN");
    const { rows } = await first.connection.query<{ id: string }>(
      'SELECT id FROM public."OutboxEvent" ORDER BY "availableAt", id LIMIT 1 FOR UPDATE',
    );
    expect(await processMergeOutboxBatch(second.connection)).toEqual({
      selected: 20,
      delivered: 20,
      unhealthy: false,
    });
    expect(await processMergeOutboxBatch(second.connection)).toEqual({
      selected: 1,
      delivered: 1,
      unhealthy: false,
    });
    expect(await db.outboxEvent.findUniqueOrThrow({ where: { id: rows[0]!.id } })).toMatchObject({
      attempts: 0,
    });
    await first.connection.query("ROLLBACK");
    expect(await processMergeOutboxBatch(second.connection)).toEqual({
      selected: 1,
      delivered: 1,
      unhealthy: false,
    });
    expect(await db.outboxConsumerCompletion.count()).toBe(22);
  } finally {
    await Promise.all([first.connection.end(), second.connection.end()]);
  }
});

it("fails a batch when an event passes its deadline during processing", async () => {
  const { workspaceId } = await connectedProject();
  await bindWorkspace(workspaceId);
  expect(await ingest(delivery())).toBe("accepted");
  const { connection } = await connectToTestDatabase();
  try {
    // Move the deadline back during processing to simulate the clock crossing it without sleeping.
    await connection.query(`
      CREATE FUNCTION public.test_pass_merge_deadline() RETURNS trigger LANGUAGE plpgsql
      AS 'BEGIN
        UPDATE public."OutboxEvent" SET "createdAt" = clock_timestamp() - interval ''121 minutes'';
        RETURN NEW;
      END;';
      CREATE TRIGGER test_pass_merge_deadline AFTER UPDATE OF "readyAt" ON public."GitHubPullRequestMerge"
      FOR EACH ROW EXECUTE FUNCTION public.test_pass_merge_deadline();
    `);
    expect(await processMergeOutboxBatch(connection)).toEqual({
      selected: 1,
      delivered: 1,
      unhealthy: true,
    });
    expect(await processMergeOutboxBatch(connection)).toEqual({
      selected: 0,
      delivered: 0,
      unhealthy: false,
    });
  } finally {
    try {
      await connection.query(`
        DROP TRIGGER IF EXISTS test_pass_merge_deadline ON public."GitHubPullRequestMerge";
        DROP FUNCTION IF EXISTS public.test_pass_merge_deadline();
      `);
    } finally {
      await connection.end();
    }
  }
});

it("allows the app runtime to read the report projection with no outbox table access", async () => {
  const { workspaceId, projectId } = await connectedProject();
  const id = randomUUID();
  await db.externalReport.create({
    data: { id, workspaceId, projectId, externalId: "case:42", title: "Synthetic report" },
  });

  const runtime = new Client(poolConfig(runtimeUrl));
  await runtime.connect();
  try {
    assertConnectedToTestDatabase(
      (await runtime.query("SELECT current_database() AS name")).rows[0].name,
    );
    const result = await runtime.query(
      'SELECT * FROM "ReceivedReport" WHERE "workspaceId" = $1 AND "projectId" = $2',
      [workspaceId, projectId],
    );
    expect(result.rows).toEqual([
      {
        id,
        workspaceId,
        projectId,
        externalId: "case:42",
        title: "Synthetic report",
        status: "Pending",
        taskId: null,
      },
    ]);
    await expect(runtime.query('SELECT 1 FROM "OutboxEvent"')).rejects.toMatchObject({
      code: "42501",
    });
    await expect(runtime.query('SELECT 1 FROM "OutboxConsumerCompletion"')).rejects.toMatchObject({
      code: "42501",
    });
  } finally {
    await runtime.end();
  }
});

it("supports previous SQL readers and writers under the runtime role after migration", async () => {
  const { workspaceId, projectId, userId } = await connectedProject();
  const runtime = new Client(poolConfig(runtimeUrl));
  const params = [projectId, workspaceId];
  const where = 'WHERE "projectId" = $1 AND "workspaceId" = $2';
  const read = async () =>
    (
      await runtime.query(
        `SELECT "workspaceId","projectId",revision,binding,"repositoryId",name,url,"verifiedAt","accessLost"
    FROM "ProjectGitHubRepository" ${where}`,
        params,
      )
    ).rows[0];
  try {
    await runtime.connect();
    expect((await read()).binding).toBe(binding);
    await runtime.query(disconnect, params);
    expect(await read()).toMatchObject({ revision: 2, binding: null });
    await runtime.query(
      `INSERT INTO "ProjectGitHubRepository"
      ("projectId","workspaceId",revision,binding,"repositoryId",name,url,"verifiedAt","accessLost")
      VALUES ($1,$2,3,$3,'44','Synthetic/Repo','https://github.com/Synthetic/Repo',now(),false)
      ON CONFLICT ("workspaceId","projectId") DO UPDATE SET
      revision=excluded.revision,binding=excluded.binding,"repositoryId"=excluded."repositoryId",
      name=excluded.name,url=excluded.url,"verifiedAt"=excluded."verifiedAt","accessLost"=excluded."accessLost"`,
      [...params, binding],
    );
    await runtime.query(
      `UPDATE "ProjectGitHubRepository" SET revision=4,"accessLost"=true,url=NULL ${where}`,
      params,
    );
    expect(await read()).toMatchObject({ revision: 4, accessLost: true });
    await runtime.query(
      `UPDATE "ProjectGitHubRepository" SET revision=5,"accessLost"=false,
      url='https://github.com/Synthetic/Repo',"verifiedAt"=now() ${where}`,
      params,
    );
    await runtime.query(
      'UPDATE "Project" SET "archivedAt"=now() WHERE id=$1 AND "workspaceId"=$2',
      params,
    );
    expect(await read()).toMatchObject({ revision: 5, accessLost: false });
    await runtime.query(disconnect, params);
    const saved = await db.project.create({
      data: { workspaceId, name: "Saved", creationKey: randomUUID() },
    });
    await db.projectGitHubRepository.create({
      data: {
        ...savedConnection(workspaceId, saved.id, userId),
        accessLost: true,
        url: null,
        lossReason: "access_denied",
      },
    });
    await runtime.query(
      `UPDATE "ProjectGitHubRepository" SET binding=NULL,"repositoryId"=NULL,
      name=NULL,url=NULL,"verifiedAt"=NULL,"accessLost"=false,revision=revision+1 ${where}`,
      [saved.id, workspaceId],
    );
    expect(
      await db.projectGitHubRepository.findFirstOrThrow({ where: { projectId: saved.id } }),
    ).toMatchObject({
      binding: null,
      appId: null,
      connectedBy: null,
      githubUserId: null,
      githubLogin: null,
      lossReason: null,
      revision: 2,
    });
  } finally {
    await runtime.end();
  }
});

it("ignores a saved session link after the pilot reconnects to the same repository", async () => {
  const scope = await connectedProject();
  await bindWorkspace(scope.workspaceId);
  await db.completedTimerSessionPullRequest.updateMany({
    data: { connectionId: randomUUID(), accountId: "33" },
  });
  const saved = await db.completedTimerSessionPullRequest.findFirstOrThrow();
  expect(await ingest(delivery())).toBe("ignored");
  expect(await db.gitHubWebhookDelivery.count()).toBe(0);
  expect(await db.gitHubPullRequestMerge.count()).toBe(0);
  const { connection } = await connectToTestDatabase();
  try {
    expect(await processMergeOutboxBatch(connection)).toMatchObject({ selected: 0 });
    await linkPullRequest(scope, 7n);
    expect(await ingest(delivery())).toBe("accepted");
    expect(await processMergeOutboxBatch(connection)).toMatchObject({ selected: 1, delivered: 1 });
    expect(
      await db.completedTimerSessionPullRequest.findUnique({ where: { id: saved.id } }),
    ).toEqual(saved);
  } finally {
    await connection.end();
  }
});

async function savedProject(change = {}) {
  const { workspaceId, projectId, userId } = await connectedProject();
  await db.projectGitHubRepository.delete({
    where: { workspaceId_projectId: { workspaceId, projectId } },
  });
  return db.projectGitHubRepository.create({
    data: { ...savedConnection(workspaceId, projectId, userId), ...change },
  });
}

it("isolates App execution, checks both grant lists and changes only matching timestamps", async () => {
  const { connection } = await connectToTestDatabase();
  const target = databaseIdentity(process.env.TEST_DATABASE_URL!).database;
  const operate = (
    action: "install" | "enable" | "disable" | "check",
    kind: "app" | "pilot" = "app",
  ) => webhookRoleOperation(connection, target, action, undefined, kind);
  const receiver = createReceiverDatabase(receiverDatabaseConfig(receiverUrl), "devws_webhook");
  const send = signedAccessEvent(receiver.recheck);
  const slots = db.projectGitHubRepository;
  try {
    await operate("install");
    expect(await operate("check")).toBe(false);
    expect(await operate("check", "pilot")).toBe(true);
    expect((await send()).status).toBe(503);
    await operate("enable");
    for (const missing of ["access", "merge"]) {
      const remaining = missing === "access" ? "merge" : "access";
      await connection.query(`DROP FUNCTION devws_webhook.github_webhook_${missing}`);
      await operate("disable");
      const { rows } = await connection.query(
        "SELECT has_function_privilege('devws_webhook_receiver',oid,'EXECUTE') AS enabled FROM pg_proc WHERE proname=$1",
        ["github_webhook_" + remaining],
      );
      expect(rows).toEqual([{ enabled: false }]);
      await operate("install");
      await operate("enable");
    }
    await operate("install", "pilot");
    expect(await operate("check")).toBe(true);
    expect(await operate("check", "pilot")).toBe(false);
    await operate("enable", "pilot");
    await operate("disable");
    expect(await operate("check", "pilot")).toBe(true);
    expect((await send()).status).toBe(503);
    await operate("enable");
    for (const [modify, restore] of [
      [
        'REVOKE INSERT ("accountId") ON "GitHubAppPullRequestMerge" FROM devws_webhook_owner',
        'GRANT INSERT ("accountId") ON "GitHubAppPullRequestMerge" TO devws_webhook_owner',
      ],
      [
        'GRANT SELECT ("receivedAt") ON "GitHubAppPullRequestMerge" TO devws_webhook_owner',
        'REVOKE SELECT ("receivedAt") ON "GitHubAppPullRequestMerge" FROM devws_webhook_owner',
      ],
      [
        'REVOKE UPDATE ("recheckAt") ON "ProjectGitHubRepository" FROM devws_webhook_owner',
        'GRANT UPDATE ("recheckAt") ON "ProjectGitHubRepository" TO devws_webhook_owner',
      ],
      [
        'GRANT SELECT ("recheckAt") ON "ProjectGitHubRepository" TO devws_webhook_receiver',
        'REVOKE SELECT ("recheckAt") ON "ProjectGitHubRepository" FROM devws_webhook_receiver',
      ],
      [
        'GRANT UPDATE ("recheckAt") ON "ProjectGitHubRepository" TO devws_app_runtime',
        'REVOKE UPDATE ("recheckAt") ON "ProjectGitHubRepository" FROM devws_app_runtime',
      ],
    ] as const) {
      await connection.query(modify);
      try {
        await expect(operate("check")).rejects.toThrow("unexpected_table_privileges");
      } finally {
        await connection.query(restore);
      }
    }
    await expect(
      receiverPool.query('SELECT * FROM "ProjectGitHubRepository"'),
    ).rejects.toMatchObject({ code: "42501" });
    const active = await savedProject();
    const sibling = await db.project.create({
      data: { workspaceId: active.workspaceId, name: "Other", creationKey: randomUUID() },
    });
    await slots.create({
      data: {
        ...savedConnection(active.workspaceId, sibling.id, active.connectedBy!),
        repositoryId: "45",
      },
    });
    const archived = await savedProject();
    await db.project.update({
      where: { id: archived.projectId },
      data: { archivedAt: new Date() },
    });
    await savedProject({ appId: "12" });
    await savedProject({ installationId: "23" });
    await savedProject({ accountId: "34" });
    await savedProject({ repositoryId: "45" });
    const lost = await savedProject({ accessLost: true, lossReason: "role_lost", url: null });
    await connectedProject();
    const disconnected = await savedProject();
    await connection.query(disconnect, [disconnected.projectId, disconnected.workspaceId]);
    const user = active.connectedBy!;
    const team = await createTeamWorkspace(db, user);
    const project = await db.project.create({
      data: { workspaceId: team, name: "Team", creationKey: randomUUID() },
    });
    const teamSlot = await slots.create({
      data: { ...savedConnection(team, project.id, user), ...sharingConfirmation(user) },
    });
    const rows = () => slots.findMany({ orderBy: { projectId: "asc" } });
    const before = await rows();
    const id = randomUUID();
    const deliver = (repo = 44) =>
      send(
        "repository",
        "privatized",
        { installation: { id: 22 }, repository: { id: repo, owner: { id: 33 } } },
        id,
      );
    expect(await (await deliver(99)).json()).toEqual({ outcome: "recheck" });
    expect(await rows()).toEqual(before);
    for (const response of await Promise.all([deliver(), deliver()]))
      expect(await response.json()).toEqual({ outcome: "recheck" });
    expect(await rows()).toEqual(
      before.map((row) =>
        [active, archived, lost, teamSlot].some((match) => match.projectId === row.projectId)
          ? { ...row, recheckAt: expect.any(Date) }
          : row,
      ),
    );
    const all = await send("installation", "suspend", { installation: { id: 22, account: null } });
    expect(await all.json()).toEqual({ outcome: "recheck" });
    expect(await slots.count({ where: { recheckAt: { not: null } } })).toBe(7);
    expect(await receipts()).toHaveLength(0);
    expect(await db.outboxEvent.count()).toBe(0);
  } finally {
    await receiver.end();
    await connection.end();
  }
});

async function linkedApp(change = {}) {
  const slot = await savedProject(change);
  const link = await db.completedTimerSessionPullRequest.findFirstOrThrow({
    where: { workspaceId: slot.workspaceId },
  });
  await db.completedTimerSessionPullRequest.update({
    where: { id: link.id },
    data: { connectionId: slot.connectionId, accountId: "33" },
  });
  return { ...slot, linkId: link.id };
}

describe("signed App merges", () => {
  const facts = db.gitHubAppPullRequestMerge;
  let receiver: ReturnType<typeof createReceiverDatabase>;
  let send: ReturnType<typeof signedAccessEvent>;
  const repository = { id: 44, owner: { id: 33 } };
  const deliver = (id = randomUUID(), at = mergedAt) =>
    send(
      "pull_request",
      "closed",
      {
        repository,
        number: 7,
        pull_request: {
          number: 7,
          state: "closed",
          merged: true,
          merged_at: at.toISOString().replace(".000Z", "Z"),
          base: { repo: repository },
        },
      },
      id,
    );
  beforeAll(async () => {
    const { connection } = await connectToTestDatabase();
    try {
      const target = databaseIdentity(process.env.TEST_DATABASE_URL!).database;
      await webhookRoleOperation(connection, target, "install", undefined, "app");
      await webhookRoleOperation(connection, target, "enable", undefined, "app");
    } finally {
      await connection.end();
    }
    receiver = createReceiverDatabase(
      { ...receiverDatabaseConfig(receiverUrl), max: 2 },
      "devws_webhook",
    );
    send = signedAccessEvent(receiver.recheck, receiver.saveMerge);
  });
  afterAll(async () => {
    await receiver?.end();
  });

  it("requires a fresh snapshot after a lock wait", async () => {
    const client = await receiverPool.connect();
    try {
      await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await expect(
        client.query(
          "SELECT * FROM devws_webhook.github_webhook_merge('11','22','44','33',7,$1,NULL)",
          [mergedAt],
        ),
      ).rejects.toThrow("requires READ COMMITTED");
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("does not backfill a later link or revisit a recorded workspace", async () => {
    const { workspaceId, projectId, connectionId } = await savedProject();
    expect((await deliver()).status).toBe(200);
    await db.completedTimerSessionPullRequest.updateMany({
      where: { workspaceId },
      data: { connectionId, accountId: "33" },
    });
    expect(await facts.count()).toBe(0);
    const fact = {
      workspaceId,
      projectId,
      repositoryId: "44",
      accountId: "33",
      number: 7n,
      mergedAt,
    };
    await facts.createMany({
      data: [
        { ...fact, number: 8n },
        { ...fact, repositoryId: "45" },
      ],
    });
    expect((await deliver()).status).toBe(200);
    expect(await facts.count()).toBe(3);
    const step = await receiverPool.query(
      "SELECT * FROM devws_webhook.github_webhook_merge('11','22','44','33',7,$1,NULL)",
      [mergedAt],
    );
    expect(step.rows).toEqual([{ next_workspace: null, failed: false }]);
    await db.workspace.delete({ where: { id: workspaceId } });
    expect(await facts.count()).toBe(0);
  });

  it("shows a signed merge only on visible sessions in eligible Teams and Personal", async () => {
    const personal = await linkedApp();
    const owner = personal.connectedBy!;
    const member = (
      await db.user.create({ data: { name: "Synthetic", email: randomUUID() + "@example.com" } })
    ).id;
    async function principal(userId: string) {
      const session = await db.session.create({
        data: { userId, token: randomUUID(), expiresAt: new Date(Date.now() + 600000) },
      });
      return { authMethod: "session" as const, userId, sessionId: session.id };
    }
    const a = await principal(owner),
      b = await principal(member);
    teamProvider();
    try {
      async function team() {
        const id = await createTeamWorkspace(db, owner, [{ userId: member, role: "MEMBER" }]);
        const project = (
          await db.project.create({
            data: { workspaceId: id, name: "Synthetic", creationKey: randomUUID() },
          })
        ).id;
        await db.projectGitHubRepository.create({ data: teamConnection(id, project, owner) });
        for (const caller of [a, b]) {
          const session = await completed(id, project, caller.userId);
          await createCompletedSessionAssociation(caller, id, project, session, {
            number: 7,
            connectionRevision: 1,
            creationKey: randomUUID(),
          });
        }
        return {
          id,
          read: async (caller: typeof a) =>
            (await listCompletedTimerSessions(caller, id, project, {})).items.map(
              (item) => item.pullRequest?.mergeStatus,
            ),
        };
      }
      const active = await team(),
        changed = await team();
      const { membershipVersion } = await db.workspaceMember.findFirstOrThrow({
        where: { workspaceId: changed.id, userId: member },
      });
      await transferTeamOwnership(a, changed.id, { userId: member, membershipVersion });
      expect((await deliver()).status).toBe(200);
      expect(await active.read(a)).toEqual(["merged", "merged"]);
      expect(await active.read(b)).toEqual(["merged"]);
      expect(await changed.read(a)).toEqual([null]);
      expect(await changed.read(b)).toEqual([null, null]);
      expect((await facts.findMany()).map((f) => f.workspaceId).sort()).toEqual(
        [active.id, personal.workspaceId].sort(),
      );
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("records each eligible workspace once, including a reconnect, without side effects", async () => {
    expect(await (await deliver()).json()).toEqual({ outcome: "processed" });
    const first = await linkedApp();
    const second = await linkedApp();
    await db.$executeRawUnsafe(disconnect, second.projectId, second.workspaceId);
    await db.projectGitHubRepository.updateMany({
      where: { workspaceId: second.workspaceId },
      data: savedConnection(second.workspaceId, second.projectId, second.connectedBy!),
    });
    await linkedApp({ accessLost: true, url: null, lossReason: "role_lost" });
    await linkedApp({ appId: "12" });
    await linkedApp({ installationId: "23" });
    await linkedApp({ accountId: "34" });
    await linkedApp({ repositoryId: "45" });
    const otherProject = await savedProject();
    const sibling = await db.project.create({
      data: { workspaceId: otherProject.workspaceId, name: "Sibling", creationKey: randomUUID() },
    });
    const siblingLink = await linkPullRequest(
      { workspaceId: otherProject.workspaceId, projectId: sibling.id },
      7n,
    );
    await db.completedTimerSessionPullRequest.update({
      where: { id: siblingLink.id },
      data: { connectionId: randomUUID(), accountId: "33" },
    });
    const archived = await linkedApp();
    await db.project.update({
      where: { id: archived.projectId },
      data: { archivedAt: new Date() },
    });
    const disconnected = await linkedApp();
    await db.$executeRawUnsafe(disconnect, disconnected.projectId, disconnected.workspaceId);
    const changed = await linkedApp();
    const newOwner = await db.user.create({ data: { name: "Other", email: "other@example.com" } });
    await db.workspace.update({
      where: { id: changed.workspaceId },
      data: { ownerId: newOwner.id },
    });
    const demoted = await linkedApp();
    await db.workspaceMember.updateMany({
      where: { workspaceId: demoted.workspaceId },
      data: { role: "VIEWER" },
    });
    await db.workspaceMember.create({
      data: { workspaceId: demoted.workspaceId, userId: newOwner.id, role: "OWNER" },
    });
    await createTeamWorkspace(db, demoted.connectedBy!);
    const missing = await linkedApp();
    await db.completedTimerSessionPullRequest.delete({ where: { id: missing.linkId } });
    for (const data of [
      { connectionId: null },
      { removedAt: new Date() },
      { accountId: "34" },
      { repositoryId: "45" },
      { number: 8n },
    ]) {
      const { linkId } = await linkedApp();
      await db.completedTimerSessionPullRequest.update({ where: { id: linkId }, data });
    }
    const team = await createTeamWorkspace(db, first.connectedBy!);
    const project = await db.project.create({
      data: { workspaceId: team, name: "Team", creationKey: randomUUID() },
    });
    const slot = await db.projectGitHubRepository.create({
      data: {
        ...savedConnection(team, project.id, first.connectedBy!),
        ...sharingConfirmation(first.connectedBy!),
      },
    });
    const link = await linkPullRequest(slot, 7n);
    await db.completedTimerSessionPullRequest.update({
      where: { id: link.id },
      data: { accountId: "33", connectionId: slot.connectionId },
    });
    const snapshot = () =>
      Promise.all([
        db.projectGitHubRepository.findMany({ orderBy: { workspaceId: "asc" } }),
        db.completedTimerSessionPullRequest.findMany({ orderBy: { id: "asc" } }),
        db.task.findMany(),
        db.timeEntry.findMany(),
      ]);
    const before = await snapshot();
    const id = randomUUID();
    for (const response of await Promise.all([deliver(id), deliver(id)]))
      expect(await response.json()).toEqual({ outcome: "processed" });
    expect(await (await deliver(randomUUID(), differentMergeTime)).json()).toEqual({
      outcome: "processed",
    });
    expect(await facts.findMany({ orderBy: { workspaceId: "asc" } })).toMatchObject(
      [first, second, slot]
        .sort((a, b) => a.workspaceId.localeCompare(b.workspaceId))
        .map(({ workspaceId, projectId }) => ({
          workspaceId,
          projectId,
          repositoryId: "44",
          accountId: "33",
          number: 7n,
          mergedAt,
        })),
    );
    expect(await snapshot()).toEqual(before);
    expect(await db.gitHubPullRequestMerge.count()).toBe(0);
    expect(await receipts()).toHaveLength(0);
    expect(await db.outboxEvent.count()).toBe(0);
  });

  it.each([
    ...races.slice(0, 4),
    { change: "ownership", update: 'UPDATE "Workspace" SET "ownerId"=$1 WHERE id=$2' },
    { change: "account deletion", update: 'DELETE FROM "Workspace" WHERE "ownerId"=$1 AND id=$2' },
  ])("rechecks after $change while waiting", async ({ change, update }) => {
    const { workspaceId, projectId, connectedBy, linkId } = await linkedApp();
    const other = await db.user.create({ data: { name: "Other", email: "other@example.com" } });
    const { connection, pid } = await connectToTestDatabase();
    let writing: Promise<Response> | undefined;
    try {
      await connection.query("BEGIN");
      if (change === "disconnect" || change === "association removal")
        await connection.query('SELECT id FROM "Project" WHERE id=$1 FOR NO KEY UPDATE', [
          projectId,
        ]);
      const ids: Record<string, string> = {
        "association removal": linkId,
        ownership: other.id,
        "account deletion": connectedBy!,
        "owner membership change": connectedBy!,
      };
      await connection.query(update, [ids[change] ?? projectId, workspaceId]);
      if (change === "account deletion")
        await connection.query('DELETE FROM "User" WHERE id=$1', [connectedBy]);
      writing = deliver();
      await waitForBlock(pid);
      await connection.query("COMMIT");
      expect(await (await writing).json()).toEqual({ outcome: "processed" });
      expect(await facts.count()).toBe(0);
    } finally {
      await connection.end();
      await writing;
    }
  });

  it.each(["loss", "move"])(
    "keeps the original project and workspace after a wait for %s",
    async (change) => {
      const [first, second] = [await linkedApp(), await linkedApp()].sort((a, b) =>
        a.workspaceId.localeCompare(b.workspaceId),
      );
      const { workspaceId, projectId } = first!;
      const sibling = await db.project.create({
        data: { workspaceId, name: "Sibling", creationKey: randomUUID() },
      });
      if (change === "move") {
        const link = await linkPullRequest({ workspaceId, projectId: sibling.id }, 7n);
        await db.completedTimerSessionPullRequest.update({
          where: { id: link.id },
          data: { connectionId: randomUUID(), accountId: "33" },
        });
      }
      const { connection, pid } = await connectToTestDatabase();
      let writing: Promise<Response> | undefined;
      try {
        await connection.query("BEGIN");
        await connection.query('SELECT id FROM "Project" WHERE id=$1 FOR NO KEY UPDATE', [
          projectId,
        ]);
        writing = deliver();
        await waitForBlock(pid);
        await connection.query(
          change === "move"
            ? 'UPDATE "ProjectGitHubRepository" SET "projectId"=$2 WHERE "projectId"=$1'
            : `UPDATE "ProjectGitHubRepository" SET "accessLost"=true, url=NULL, "lossReason"='role_lost' WHERE "projectId"=$1`,
          change === "move" ? [projectId, sibling.id] : [projectId],
        );
        await connection.query("COMMIT");
        expect(await (await writing).json()).toEqual({ outcome: "processed" });
        expect(await facts.findMany()).toMatchObject([
          { workspaceId: second!.workspaceId, projectId: second!.projectId },
        ]);
      } finally {
        await connection.end();
        await writing;
      }
    },
  );

  it("commits in order, continues past a lock timeout and finishes on redelivery", async () => {
    const rows = await Promise.all(Array.from({ length: 3 }, () => linkedApp()));
    const [first, blocked, last] = rows.sort((a, b) => a.workspaceId.localeCompare(b.workspaceId));
    const { connection, pid } = await connectToTestDatabase();
    const id = randomUUID();
    let writing: Promise<Response> | undefined;
    try {
      await connection.query("BEGIN");
      await connection.query('SELECT id FROM "Project" WHERE id=$1 FOR UPDATE', [
        blocked!.projectId,
      ]);
      writing = deliver(id);
      await waitForBlock(pid);
      expect(await facts.findMany()).toMatchObject([{ workspaceId: first!.workspaceId }]);
      await connection.query('SELECT id FROM "Workspace" WHERE id=$1 FOR UPDATE NOWAIT', [
        first!.workspaceId,
      ]);
      await expect.poll(() => facts.count(), { timeout: 3000 }).toBe(2);
      await connection.query("COMMIT");
      expect(await (await writing).json()).toEqual({ outcome: "temporarily_unavailable" });
      expect(await facts.findMany({ orderBy: { workspaceId: "asc" } })).toMatchObject([
        { workspaceId: first!.workspaceId },
        { workspaceId: last!.workspaceId },
      ]);
      expect((await deliver(id)).status).toBe(200);
      expect(await facts.count()).toBe(3);
    } finally {
      await connection.end();
      await writing;
    }
  });

  it("skips a failed insert and retries only the missing workspace", async () => {
    const workspaces = await Promise.all(Array.from({ length: 3 }, () => linkedApp()));
    const middle = workspaces.map((row) => row.workspaceId).sort()[1]!;
    const { connection } = await connectToTestDatabase();
    try {
      await connection.query(
        `ALTER TABLE "GitHubAppPullRequestMerge" ADD CONSTRAINT synthetic_failure CHECK ("workspaceId" <> '${middle}')`,
      );
      expect((await deliver()).status).toBe(503);
      expect(await facts.count()).toBe(2);
    } finally {
      await connection.query(
        'ALTER TABLE "GitHubAppPullRequestMerge" DROP CONSTRAINT synthetic_failure',
      );
      await connection.end();
    }
    expect((await deliver()).status).toBe(200);
    expect(await facts.count()).toBe(3);
  });

  it("processes 200 workspaces within the deadline alongside an access event", async () => {
    for (let i = 0; i < 20; i++) await Promise.all(Array.from({ length: 10 }, () => linkedApp()));
    const start = performance.now();
    const writing = deliver();
    await expect.poll(() => facts.count(), { interval: 5 }).toBeGreaterThan(0);
    expect((await send()).status).toBe(200);
    expect((await writing).status).toBe(200);
    expect(performance.now() - start).toBeLessThan(6250);
    expect(await facts.count()).toBe(200);
    expect(await db.projectGitHubRepository.count({ where: { recheckAt: { not: null } } })).toBe(
      200,
    );
  });
  it("orders concurrent access events with check saves, disconnect, archive, deletion and time writes", async () => {
    const rows = await Promise.all(Array.from({ length: 10 }, () => linkedApp()));
    const send = signedAccessEvent(async ({ appId, installationId, accountId }) => {
      await receiverPool.query("SELECT devws_webhook.github_webhook_access($1,$2,$3,NULL)", [
        appId,
        installationId,
        accountId,
      ]);
    });
    const events = Array.from({ length: 12 }, async () => {
      for (let i = 0; i < 5; i++) expect((await send()).status).toBe(200);
    });
    const writes = rows.map(async ({ workspaceId, projectId, connectedBy }, index) => {
      const where = { workspaceId, projectId };
      await db.$transaction(async (tx) => {
        if (index % 5 === 0) {
          await tx.workspace.delete({ where: { id: workspaceId } });
          await tx.user.delete({ where: { id: connectedBy! } });
          return;
        }
        await tx.$queryRaw`SELECT id FROM "Workspace" WHERE id=${workspaceId}::uuid FOR SHARE`;
        await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${projectId}::uuid FOR NO KEY UPDATE`;
        switch (index % 5) {
          case 1:
            await tx.projectGitHubRepository.updateMany({
              where,
              data: { verifiedAt: new Date() },
            });
            break;
          case 2:
            await tx.$executeRawUnsafe(disconnect, projectId, workspaceId);
            break;
          case 3:
            await tx.project.update({ where: { id: projectId }, data: { archivedAt: new Date() } });
            break;
          case 4:
            await tx.timeEntry.create({
              data: {
                ...where,
                creationKey: randomUUID(),
                startsAt: mergedAt,
                endsAt: differentMergeTime,
                billable: false,
              },
            });
        }
      });
    });
    const results = await Promise.allSettled([
      ...events,
      ...writes,
      deliver().then((res) => expect(res.status).toBe(200)),
      deliver().then((res) => expect(res.status).toBe(200)),
    ]);
    expect(results.filter((result) => result.status === "rejected")).toEqual([]);
    expect(
      await db.projectGitHubRepository.count({
        where: { binding: "app", recheckAt: { not: null } },
      }),
    ).toBe(6);
  });
});
