import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeEach, expect, it } from "vitest";
import type { Prisma } from "@/generated/prisma/client";
import { getDb, poolConfig } from "@/lib/db";
import { assertConnectedToTestDatabase } from "../../prisma/db-target-guard";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();
const binding = "a".repeat(64);
const digest = "b".repeat(64);
const otherDigest = "c".repeat(64);
const mergedAt = new Date("2026-02-01T10:11:12.000Z");
const differentMergeTime = new Date("2026-02-01T10:11:13.000Z");
const signature = "(uuid, text, text, text, text, bigint, timestamptz)";
const disconnect = `UPDATE "ProjectGitHubRepository"
  SET "binding" = NULL, "repositoryId" = NULL, "name" = NULL, "url" = NULL, "verifiedAt" = NULL,
      "revision" = "revision" + 1
  WHERE "projectId" = $1 AND "workspaceId" = $2`;

beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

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

async function ingest(
  input: ReturnType<typeof delivery>,
  client: Pick<Prisma.TransactionClient, "$queryRaw"> = db,
) {
  const [row] = await client.$queryRaw<{ result: string }[]>`
    SELECT github_webhook_ingest(
      ${input.id}::uuid, ${input.digest}::text, ${input.installation}::text,
      ${input.repository}::text, ${input.owner}::text, ${input.number}::bigint,
      ${input.mergedAt}::timestamptz
    ) AS result
  `;
  return row?.result;
}

async function receipts() {
  return db.$queryRaw<{ deliveryId: string; workspaceId: string; bodyDigest: string }[]>`
    SELECT "deliveryId", "workspaceId", "bodyDigest" FROM "GitHubWebhookDelivery"
    ORDER BY "deliveryId"
  `;
}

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
  expect(await db.gitHubPullRequestMerge.findMany()).toMatchObject([{ number: 7n, mergedAt }]);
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
    WHERE n.nspname = current_schema() AND p.proname = 'github_webhook_ingest'
  `;
  expect(routine).toMatchObject({ definer: true, publicExecute: false });
  expect(routine?.config).toContainEqual(
    expect.stringMatching(/^search_path=pg_catalog.*pg_temp$/),
  );
});

// CI and the isolated local cluster can create roles. The normal Neon test owner cannot.
// The role and its grants are created inside a transaction and are rolled back.
it("allows only the granted operation and ignores caller schema shadowing", async (context) => {
  const [permission] = await db.$queryRaw<{ canCreateTestRole: boolean; schema: string }[]>`
    SELECT rolsuper AS "canCreateTestRole", current_schema() AS schema
    FROM pg_roles WHERE rolname = current_user
  `;
  if (!permission?.canCreateTestRole) context.skip("This test needs an isolated PostgreSQL admin.");
  const { workspaceId } = await connectedProject();
  await bindWorkspace(workspaceId);
  const { connection } = await connectToTestDatabase();
  const role = `"webhook_test_${randomUUID().replaceAll("-", "")}"`;
  const schema = `"${permission!.schema.replaceAll('"', '""')}"`;
  const routine = `${schema}.github_webhook_ingest`;
  const call = (id: string, time: Date | string = mergedAt) =>
    connection.query<{ result: string }>(
      `SELECT ${routine}($1::uuid, $2::text, '22', '44', '33', 7::bigint, $3::timestamptz) AS result`,
      [id, digest, time],
    );
  async function denied(operation: () => Promise<unknown>) {
    await connection.query("SAVEPOINT denied_operation");
    await expect(operation()).rejects.toMatchObject({ code: "42501" });
    await connection.query("ROLLBACK TO SAVEPOINT denied_operation");
    await connection.query("RELEASE SAVEPOINT denied_operation");
  }
  try {
    await connection.query("BEGIN");
    await connection.query(`CREATE ROLE ${role} NOLOGIN NOINHERIT`);
    await connection.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
    await connection.query(`SET LOCAL ROLE ${role}`);
    await denied(() => call(randomUUID()));
    await connection.query("RESET ROLE");
    await connection.query(`GRANT EXECUTE ON FUNCTION ${routine}${signature} TO ${role}`);
    await connection.query(`SET LOCAL ROLE ${role}`);
    for (const table of [
      "User",
      "Project",
      "GitHubWebhookBinding",
      "GitHubWebhookDelivery",
      "GitHubPullRequestMerge",
    ]) {
      await denied(() => connection.query(`SELECT * FROM ${schema}."${table}"`));
    }
    await denied(() => connection.query(`DELETE FROM ${schema}."Project"`));
    await denied(() => connection.query(`DELETE FROM ${schema}."GitHubPullRequestMerge"`));
    await denied(() => connection.query(`CREATE TABLE ${schema}.webhook_shadow (id integer)`));
    await connection.query('CREATE TEMP TABLE "ProjectGitHubRepository" (wrong_column integer)');
    await connection.query(`SET LOCAL search_path = pg_temp, ${schema}, pg_catalog`);
    const deliveryId = randomUUID();
    expect((await call(deliveryId, "10000-01-01T00:00:00Z")).rows).toEqual([{ result: "ignored" }]);
    expect((await call(deliveryId, "0001-01-01 00:00:00+00 BC")).rows).toEqual([
      { result: "ignored" },
    ]);
    expect((await call(deliveryId)).rows).toEqual([{ result: "accepted" }]);
    expect((await call(deliveryId)).rows).toEqual([{ result: "duplicate" }]);
  } finally {
    try {
      await connection.query("ROLLBACK");
    } finally {
      await connection.end();
    }
  }
  expect(await db.gitHubPullRequestMerge.count()).toBe(0);
});
