import { createHash, randomUUID } from "node:crypto";
import pg from "pg";
import { uuidv7 } from "../../../src/lib/uuidv7";
import { withUtcDatabaseUrl } from "../../../prisma/postgres-time-zone";
import { assertConnectedToTestDatabase } from "../../../prisma/db-target-guard";
import { E2E_GITHUB_BINDING, E2E_USERS, testDatabaseUrl } from "./env";

/**
 * Runs `fn` with a connection to the test database. The connection URL passed the guard, and the
 * server must report a database name that ends with `_test`.
 */
export async function withTestDatabase<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: withUtcDatabaseUrl(testDatabaseUrl()) });
  try {
    await client.connect();
  } catch {
    // Do not attach the original error: its message can contain the host name.
    throw new Error("E2E: cannot connect to the test database.");
  }
  try {
    const { rows } = await client.query<{ name: string }>("SELECT current_database() AS name");
    assertConnectedToTestDatabase(rows[0]?.name ?? "");
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Deletes all rate-limit counters before a test. */
export function clearRateLimits(): Promise<void> {
  return withTestDatabase(async (client) => {
    await client.query('DELETE FROM "RateLimit"');
  });
}

export function countRateLimits(): Promise<number> {
  return withTestDatabase(async (client) => {
    const { rows } = await client.query<{ count: number }>('SELECT count(*)::int FROM "RateLimit"');
    return rows[0]!.count;
  });
}

export function countFeedbackStatusEvents(feedbackId: string): Promise<number> {
  return withTestDatabase(async (client) => {
    const { rows } = await client.query<{ count: number }>(
      `SELECT count(*)::int FROM "PlatformAuditEvent"
       WHERE "feedbackId" = $1 AND action = 'FEEDBACK_STATUS_CHANGED'`,
      [feedbackId],
    );
    return rows[0]!.count;
  });
}

export function countFeedbackSubmissions(email: string): Promise<number> {
  return withTestDatabase(async (client) => {
    const { rows } = await client.query<{ count: number }>(
      `SELECT count(*)::int FROM "Feedback" f JOIN "User" u ON u.id = f."userId"
       WHERE u.email = $1`,
      [email],
    );
    return rows[0]!.count;
  });
}

export function seedWorkspacePageTeams(
  owner: keyof typeof E2E_USERS,
  prefix: string,
  count = 21,
): Promise<void> {
  const start = Date.UTC(2025, 0, 2);
  const ids = Array.from({ length: count }, (_, index) => uuidv7(start + index));
  return withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `WITH teams AS (
         INSERT INTO "Workspace" (id, name, slug, type, "ownerId", "createdAt", "updatedAt")
         SELECT team.id, $4::text || ' ' || team.number, 't-' || team.id, 'TEAM', u.id,
           $3::timestamptz + team.number * interval '1 millisecond', now()
         FROM "User" u CROSS JOIN unnest($1::uuid[]) WITH ORDINALITY AS team(id, number)
         WHERE u.email = $2
         RETURNING id, "ownerId"
       )
       INSERT INTO "WorkspaceMember" ("workspaceId", "userId", role, "updatedAt")
       SELECT id, "ownerId", 'OWNER', now() FROM teams`,
      [ids, E2E_USERS[owner].email, new Date(start), prefix],
    );
    if (rowCount !== count) throw new Error("Missing synthetic Team workspaces.");
  });
}

export function seedHerdrAlertFixtureLinks(
  deviceId: string,
  streamId: string,
  projectId: string,
  agentSessionIds: string[],
): Promise<void> {
  return withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `INSERT INTO "HerdrAssociation"
         ("workspaceId", "userId", "deviceId", "streamId", "agentSessionId", "projectId")
       SELECT d."workspaceId", d."userId", d.id, $2::uuid, agent.id, p.id
       FROM "HerdrDevice" d
       JOIN "User" u ON u.id = d."userId"
       JOIN "Project" p ON p."workspaceId" = d."workspaceId"
       CROSS JOIN unnest($4::uuid[]) AS agent(id)
       WHERE d.id = $1 AND p.id = $3 AND u.email = $5`,
      [deviceId, streamId, projectId, agentSessionIds, E2E_USERS.herdrFilteredAlerts.email],
    );
    if (rowCount !== agentSessionIds.length) throw new Error("Missing synthetic Herdr links.");
  });
}

/** Adds a task to the synthetic Team project for the invitation test. */
export function seedTeamTask(projectId: string): Promise<void> {
  return withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `INSERT INTO "Task" ("id", "workspaceId", "projectId", "creationKey", "title", "description", "type", "updatedAt")
       SELECT $2, project."workspaceId", project."id", $3, 'Shared task', 'Team task description.', 'BUG', now()
       FROM "Project" project
       JOIN "Workspace" workspace ON workspace."id" = project."workspaceId"
       JOIN "User" owner ON owner."id" = workspace."ownerId"
       WHERE project."id" = $1 AND workspace."type" = 'TEAM' AND owner."email" = $4`,
      [projectId, randomUUID(), randomUUID(), E2E_USERS.invitationOwner.email],
    );
    if (rowCount !== 1) throw new Error("E2E: expected one synthetic Team task.");
  });
}

/**
 * Deletes E2E users and their data (default: all E2E users). Only emails of `E2E_USERS` are
 * permitted. Delete payment records before their workspaces. Delete workspaces before their owners.
 */
export function deleteE2eUsers(
  emails: readonly string[] = Object.values(E2E_USERS).map((user) => user.email),
): Promise<void> {
  const known = new Set<string>(Object.values(E2E_USERS).map((user) => user.email));
  if (!emails.every((email) => known.has(email))) {
    throw new Error("E2E: only E2E users can be deleted.");
  }
  return withTestDatabase(async (client) => {
    await client.query("BEGIN");
    try {
      for (const table of ["InvoicePaymentReversal", "InvoicePayment"]) {
        await client.query(
          `DELETE FROM "${table}" WHERE "workspaceId" IN (
             SELECT w.id FROM "Workspace" w JOIN "User" u ON u.id = w."ownerId" WHERE u.email = ANY($1)
           )`,
          [emails],
        );
      }
      await client.query(
        'DELETE FROM "Workspace" WHERE "ownerId" IN (SELECT id FROM "User" WHERE email = ANY($1))',
        [emails],
      );
      await client.query(
        'DELETE FROM "Verification" WHERE value IN (SELECT id::text FROM "User" WHERE email = ANY($1))',
        [emails],
      );
      await client.query('DELETE FROM "User" WHERE email = ANY($1)', [emails]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

export function setE2ePlatformRole(
  role: "ADMIN" | "USER",
  email: string = E2E_USERS.platformAdmin.email,
): Promise<void> {
  return withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `UPDATE "User" SET "platformRole" = $1 WHERE email = $2`,
      [role, email],
    );
    if (rowCount !== 1) throw new Error("Missing synthetic platform admin.");
  });
}

/** Saves a synthetic customer and, if active, a Stripe grant for an E2E account. */
export function seedE2eStripeBilling(user: keyof typeof E2E_USERS, active: boolean): Promise<void> {
  return withTestDatabase(async (client) => {
    const result = await client.query<{ id: string }>('SELECT id FROM "User" WHERE email = $1', [
      E2E_USERS[user].email,
    ]);
    const userId = result.rows[0]?.id;
    if (!userId) throw new Error("Missing synthetic billing account.");
    await client.query("BEGIN");
    try {
      await client.query(
        `INSERT INTO "BillingCustomer" ("userId", "stripeCustomerId", "stripeSubscriptionId", "subscriptionStatus", "currentPeriodEnd")
        VALUES ($1, $2, $3, $4, $5) ON CONFLICT ("userId") DO UPDATE SET
        "stripeSubscriptionId" = EXCLUDED."stripeSubscriptionId", "subscriptionStatus" = EXCLUDED."subscriptionStatus", "currentPeriodEnd" = EXCLUDED."currentPeriodEnd"`,
        [
          userId,
          `cus_${userId}`,
          active ? `sub_${userId}` : null,
          active ? "active" : null,
          active ? new Date("2027-01-15T12:30:00Z") : null,
        ],
      );
      if (active) {
        await client.query(
          `INSERT INTO "PlanGrant" (id, "userId", plan, source, "startsAt", "grantedBy", reason, "updatedAt")
          VALUES ($1, $2, 'PRO', 'STRIPE', now(), $3, 'Stripe subscription', now())`,
          [uuidv7(), userId, "00000000-0000-4000-8000-000000000000"],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  });
}

export function setMatrixTeamMemberRole(
  workspaceId: string,
  role: "MEMBER" | "ADMIN",
): Promise<void> {
  return withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `UPDATE "WorkspaceMember" m SET role = $2, "membershipVersion" = gen_random_uuid(), "updatedAt" = now()
       FROM "Workspace" w JOIN "User" owner ON owner.id = w."ownerId", "User" member
       WHERE m."workspaceId" = w.id AND m."userId" = member.id
         AND w.id = $1 AND w.type = 'TEAM' AND owner.email = $3 AND member.email = $4`,
      [workspaceId, role, E2E_USERS.matrixOwner.email, E2E_USERS.matrixOutsider.email],
    );
    if (rowCount !== 1) throw new Error("Missing synthetic Team membership.");
  });
}

/** The number of `User` rows with this email (case-insensitive). */
export function countUsers(email: string): Promise<number> {
  return withTestDatabase(async (client) => {
    const { rows } = await client.query<{ count: string }>(
      'SELECT count(*) AS count FROM "User" WHERE lower(email) = lower($1)',
      [email],
    );
    return Number(rows[0]?.count ?? 0);
  });
}

/** The number of `Session` rows of the user with this email (case-insensitive). */
export function countSessions(email: string): Promise<number> {
  return withTestDatabase(async (client) => {
    const { rows } = await client.query<{ count: string }>(
      'SELECT count(*) AS count FROM "Session" s JOIN "User" u ON u.id = s."userId" WHERE lower(u.email) = lower($1)',
      [email],
    );
    return Number(rows[0]?.count ?? 0);
  });
}

/** Changes the preferred time zone of a registered synthetic E2E user. */
export function setE2eTimeZone(email: string, timeZone: string): Promise<void> {
  if (!Object.values(E2E_USERS).some((user) => user.email === email)) {
    throw new Error("E2E: only E2E user preferences can be changed.");
  }
  return withTestDatabase(async (client) => {
    const result = await client.query(
      'UPDATE "UserPreferences" SET timezone = $2 WHERE "userId" = (SELECT id FROM "User" WHERE email = $1)',
      [email, timeZone],
    );
    if (result.rowCount !== 1) throw new Error("E2E: expected one set of user preferences.");
  });
}

/** Adds earlier work to the paused timer of the synthetic time-zone test user. */
export function addE2eTimerInterval(startsAt: string, endsAt: string): Promise<void> {
  return withTestDatabase(async (client) => {
    const result = await client.query(
      `INSERT INTO "ProjectTimerSegment" ("workspaceId", "projectId", "startsAt", "endsAt")
       SELECT timer."workspaceId", timer."projectId", $2, $3
       FROM "ProjectTimer" timer
       JOIN "Workspace" workspace ON workspace."id" = timer."workspaceId"
       JOIN "User" owner ON owner."id" = workspace."ownerId"
       WHERE owner."email" = $1 AND workspace."type" = 'PERSONAL'
         AND timer."projectId" IS NOT NULL AND timer."runningSince" IS NULL`,
      [E2E_USERS.timerZone.email, startsAt, endsAt],
    );
    if (result.rowCount !== 1) throw new Error("E2E: expected one paused timer.");
  });
}

/** Moves the start of the selected synthetic browser timer back by ten seconds. */
export function ageGitHubE2eTimer(
  projectId: string,
  owner:
    | "githubPullRequests"
    | "githubOwner"
    | "terminalStart"
    | "manualErrors"
    | "herdrLive" = "githubPullRequests",
): Promise<void> {
  return withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `UPDATE "${owner === "githubOwner" ? "TeamProjectTimer" : "ProjectTimer"}" AS t
       SET "runningSince" = t."runningSince" - interval '10 seconds',
           "lastTransitionAt" = t."lastTransitionAt" - interval '10 seconds'
       FROM "Workspace" AS w JOIN "User" AS u ON u.id = w."ownerId"
       WHERE t."workspaceId" = w.id AND t."projectId" = $1::uuid
         AND u.email = $2 AND t."runningSince" IS NOT NULL`,
      [projectId, E2E_USERS[owner].email],
    );
    if (rowCount !== 1) throw new Error("Missing synthetic running timer");
  });
}

/** Persists the mocked browser selection. Integration tests exercise the real write handler. */
export function seedSessionPullRequest(
  sessionId: string,
  projectId: string,
  creationKey: string,
  number: number,
  owner: "githubPullRequests" | "sessionPersonal" = "githubPullRequests",
): Promise<string> {
  return withTestDatabase(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO "CompletedTimerSessionPullRequest"
         ("id", "workspaceId", "projectId", "sessionId", "repositoryId", "repositoryName",
          "number", "connectionRevision", "creationKey")
       SELECT gen_random_uuid(), s."workspaceId", s."projectId", s.id, '44', 'Synthetic/Repo',
         $4, 1, $3::uuid
       FROM "CompletedTimerSession" s JOIN "Workspace" w ON w.id = s."workspaceId"
       JOIN "User" u ON u.id = w."ownerId"
       WHERE s.id = $1::uuid AND s."projectId" = $2::uuid AND u.email = $5
       ON CONFLICT ("workspaceId", "projectId", "sessionId", "creationKey")
       DO UPDATE SET "creationKey" = EXCLUDED."creationKey"
       RETURNING id`,
      [sessionId, projectId, creationKey, number, E2E_USERS[owner].email],
    );
    if (!rows[0]) throw new Error("Missing synthetic completed timer session");
    return rows[0].id;
  });
}

/** Adds a merge fact for the synthetic browser project. Integration tests exercise ingest. */
export function seedSessionPullRequestMerge(projectId: string, number: number): Promise<void> {
  return withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `INSERT INTO "GitHubPullRequestMerge"
         ("workspaceId", "projectId", "repositoryId", "number", "mergedAt")
       SELECT p."workspaceId", p.id, '44', $2, '2026-07-01T12:34:56Z'::timestamptz
       FROM "Project" p JOIN "Workspace" w ON w.id = p."workspaceId"
       JOIN "User" u ON u.id = w."ownerId"
       WHERE p.id = $1::uuid AND u.email = $3`,
      [projectId, number, E2E_USERS.githubPullRequests.email],
    );
    if (rowCount !== 1) throw new Error("Missing synthetic project for the merge fact");
  });
}

export function ageSessionPullRequestMerge(projectId: string): Promise<void> {
  return withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `UPDATE "GitHubPullRequestMerge" m SET "receivedAt" = clock_timestamp() - interval '121 minutes'
       FROM "Workspace" w JOIN "User" u ON u.id = w."ownerId"
       WHERE m."workspaceId" = w.id AND m."projectId" = $1::uuid AND u.email = $2`,
      [projectId, E2E_USERS.githubPullRequests.email],
    );
    if (rowCount !== 1) throw new Error("Missing synthetic merge fact.");
  });
}

export function processSessionPullRequestMerge(): Promise<void> {
  return withTestDatabase(async (client) => {
    const { rows } = await client.query<{ id: string; token: string }>(
      "SELECT * FROM public.merge_outbox_claim()",
    );
    if (rows.length !== 1) throw new Error("Expected one synthetic merge event.");
    const { id, token } = rows[0]!;
    await client.query("SELECT public.merge_outbox_process($1::uuid, $2::uuid)", [id, token]);
  });
}

/** Adds one historical entry written by the previous app for the synthetic Earnings test. */
export function addE2eUnreviewedEntry(): Promise<void> {
  return withTestDatabase(async (client) => {
    const result = await client.query(
      `INSERT INTO "TimeEntry"
         ("id", "workspaceId", "projectId", "creationKey", "startsAt", "endsAt", "updatedAt")
       SELECT gen_random_uuid(), workspace.id, project.id, gen_random_uuid(),
         '2024-12-30T00:00:00Z'::timestamptz, '2024-12-30T00:00:01Z'::timestamptz, now()
       FROM "Project" project
       JOIN "Workspace" workspace ON workspace.id = project."workspaceId"
       JOIN "User" owner ON owner.id = workspace."ownerId"
       WHERE owner.email = $1 AND workspace.type = 'PERSONAL' AND project.name = $2`,
      [E2E_USERS.earnings.email, "Synthetic earnings project"],
    );
    if (result.rowCount !== 1) throw new Error("E2E: expected one synthetic earnings project.");
  });
}

/** Sets the ID of the synthetic owner's empty Personal workspace to the E2E binding. */
export async function bindE2eGitHubPullRequestWorkspace(
  owner: "githubPullRequests" | "accessibility" = "githubPullRequests",
): Promise<void> {
  await withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `UPDATE "Workspace" AS w SET id = $1::uuid
       FROM "User" AS u
       WHERE w."ownerId" = u.id AND u.email = $2 AND w.type = 'PERSONAL'
         AND NOT EXISTS (SELECT 1 FROM "Project" p WHERE p."workspaceId" = w.id)`,
      [E2E_GITHUB_BINDING.workspaceId, E2E_USERS[owner].email],
    );
    if (rowCount !== 1) throw new Error("Missing empty synthetic GitHub workspace");
  });
}

/** Adds a synthetic saved connection to a GitHub pilot browser fixture. */
export async function seedGitHubRepository(
  projectId: string,
  configured = false,
  owner:
    "githubPullRequests" | "accessibility" | "teamPageOwner" | "frameOwner" = "githubPullRequests",
): Promise<void> {
  const email = configured ? E2E_USERS[owner].email : E2E_USERS.githubRepository.email;
  const binding = configured
    ? createHash("sha256").update(JSON.stringify(E2E_GITHUB_BINDING)).digest("hex")
    : "a".repeat(64);
  await withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `INSERT INTO "ProjectGitHubRepository"
         ("workspaceId", "projectId", "revision", "binding", "repositoryId", "name", "url", "verifiedAt")
       SELECT p."workspaceId", p.id, 1, $3, '44', 'Synthetic/Repo',
         'https://github.com/Synthetic/Repo', now()
       FROM "Project" p JOIN "Workspace" w ON w.id = p."workspaceId"
       JOIN "User" u ON u.id = w."ownerId"
       WHERE p.id = $1::uuid AND u.email = $2`,
      [projectId, email, binding],
    );
    if (rowCount !== 1) throw new Error("Missing synthetic GitHub project");
  });
}

/** Ages the current presence of the synthetic owner so the browser can observe expiry. */
export function expireTeamPresence(workspaceId: string): Promise<void> {
  return withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `UPDATE "WorkspaceMember" member
       SET "onlineUntil" = statement_timestamp() - INTERVAL '1 second'
       FROM "Workspace" team, "User" account
       WHERE member."workspaceId" = team.id AND team.id = $1 AND team.type = 'TEAM'
         AND member."userId" = team."ownerId" AND account.id = member."userId"
         AND account.email = $2 AND member."shareOnlinePresence"`,
      [workspaceId, E2E_USERS.presence.email],
    );
    if (rowCount !== 1) throw new Error("E2E: expected one synthetic Team presence.");
  });
}

/** Adds two reports to the synthetic Personal project and processes one. */
export function seedReceivedReports(
  projectId: string,
  owner: "receivedReports" | "accessibility" | "teamPageOwner" = "receivedReports",
): Promise<void> {
  return withTestDatabase(async (client) => {
    const processed = randomUUID();
    const pending = randomUUID();
    const token = randomUUID();
    const result = await client.query(
      `INSERT INTO "ExternalReport" ("id", "workspaceId", "projectId", "externalId", "title", "description")
       SELECT report.id, project."workspaceId", project."id", report.external_id, report.title, 'Synthetic report payload'
       FROM "Project" project
       JOIN "Workspace" workspace ON workspace."id" = project."workspaceId"
       JOIN "User" owner ON owner."id" = workspace."ownerId"
       CROSS JOIN (VALUES ($2::uuid, 'case:42', 'Report with a task'), ($3::uuid, 'case:43', 'Pending report'))
         AS report(id, external_id, title)
       WHERE project."id" = $1 AND workspace."type" = 'PERSONAL' AND owner."email" = $4`,
      [projectId, processed, pending, E2E_USERS[owner].email],
    );
    if (result.rowCount !== 2) throw new Error("E2E: expected two synthetic reports.");
    await client.query(
      `UPDATE "OutboxEvent" SET "claimToken" = $2, "availableAt" = now() + interval '1 minute' WHERE "id" = $1`,
      [processed, token],
    );
    const { rows } = await client.query<{ processed: boolean }>(
      "SELECT merge_outbox_process($1, $2) AS processed",
      [processed, token],
    );
    if (!rows[0]?.processed) throw new Error("E2E: expected one processed report.");
  });
}

export function seedInvoiceProject(
  projectId: string,
  workDate: string,
  owner:
    | "appearance"
    | "invoiceOwner"
    | "accessibility"
    | "matrixOwner"
    | "shellInvoice" = "invoiceOwner",
): Promise<void> {
  return withTestDatabase(async (client) => {
    const { rows } = await client.query<{ workspaceId: string }>(
      `INSERT INTO "ProjectRate" ("id", "workspaceId", "projectId", "revision", "amount", "currency", "effectiveAt")
       SELECT gen_random_uuid(), project."workspaceId", project.id, rate.revision, rate.amount, 'EUR', rate."effectiveAt"
       FROM "Project" project JOIN "Workspace" workspace ON workspace.id = project."workspaceId"
       JOIN "User" owner ON owner.id = workspace."ownerId"
       CROSS JOIN (VALUES
         (1, 9.0001, $3::timestamptz),
         (2, $4::numeric, $3::timestamptz + interval '2 seconds')
       ) AS rate(revision, amount, "effectiveAt")
       WHERE project.id = $1 AND owner.email = $2
       RETURNING "workspaceId"`,
      [
        projectId,
        E2E_USERS[owner].email,
        `${workDate}T00:00:00Z`,
        owner === "shellInvoice" ? "1000" : "18.1234",
      ],
    );
    if (!rows[0]) throw new Error("Missing synthetic invoice project.");
    if (owner !== "invoiceOwner") return;
    const { rowCount } = await client.query(
      `INSERT INTO "WorkspaceMember" ("workspaceId", "userId", "role", "updatedAt")
       SELECT $1, id, 'MEMBER', now() FROM "User" WHERE email = $2`,
      [rows[0].workspaceId, E2E_USERS.invoiceMember.email],
    );
    if (rowCount !== 1) throw new Error("Missing synthetic invoice member.");
  });
}

export function seedInvoiceEntries(projectId: string): Promise<string[]> {
  return withTestDatabase(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `WITH entries AS (
         INSERT INTO "TimeEntry" (id, "workspaceId", "projectId", "creationKey", "startsAt", "endsAt", billable, "updatedAt")
         SELECT gen_random_uuid(), project."workspaceId", project.id, gen_random_uuid(),
           '2024-12-30T00:01:00Z'::timestamptz + n * interval '1 second',
           '2024-12-30T00:01:00Z'::timestamptz + (n + 1) * interval '1 second',
           true, now()
         FROM "Project" project
         JOIN "Workspace" workspace ON workspace.id = project."workspaceId"
         JOIN "User" owner ON owner.id = workspace."ownerId"
         CROSS JOIN generate_series(1, 100) AS n
         WHERE project.id = $1 AND workspace.type = 'TEAM' AND owner.email = $2
         RETURNING *
       )
       INSERT INTO "TimeEntryPriceSegment"
         ("workspaceId", "entryId", "startsAt", "endsAt", "rateAmount", currency, "rateRevision")
       SELECT "workspaceId", id, "startsAt", "endsAt", 18.1234, 'EUR', 2
       FROM entries
       RETURNING "entryId" AS id`,
      [projectId, E2E_USERS.invoiceOwner.email],
    );
    if (rows.length !== 100) throw new Error("Missing synthetic invoice entries.");
    return rows.map(({ id }) => id);
  });
}

/** Fail reads of one column in the isolated, single-worker browser database. */
export function withFailedShellRead(table: "Project" | "Workspace", check: () => Promise<void>) {
  return withTestDatabase(async (client) => {
    const column = table === "Project" ? "archivedAt" : "name";
    await client.query(`ALTER TABLE "${table}" RENAME COLUMN "${column}" TO unavailable_column`);
    try {
      await check();
    } finally {
      await client.query(`ALTER TABLE "${table}" RENAME COLUMN unavailable_column TO "${column}"`);
    }
  });
}

export function withDelayedPage(
  check: () => Promise<void>,
  table: "Project" | "UserPreferences" = "Project",
) {
  return withTestDatabase(async (client) => {
    await client.query("BEGIN");
    try {
      await client.query(
        table === "Project"
          ? 'LOCK TABLE "Project" IN ACCESS EXCLUSIVE MODE'
          : 'LOCK TABLE "UserPreferences" IN ACCESS EXCLUSIVE MODE',
      );
      await check();
    } finally {
      await client.query("ROLLBACK");
    }
  });
}

export function removePersonalWorkspace() {
  return withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `DELETE FROM "Workspace" w USING "User" u
       WHERE w."ownerId" = u.id AND u.email = $1 AND w.type = 'PERSONAL'`,
      [E2E_USERS.shellRepair.email],
    );
    if (rowCount !== 1) throw new Error("Missing synthetic Personal workspace.");
  });
}

export async function seedBranchAttachment(
  projectId: string,
  parent: { taskId: string } | { sessionId: string },
  branch: string,
  sha: string,
  owner: "githubPullRequests" | "sessionPersonal" | "teamPageOwner" = "githubPullRequests",
) {
  return withTestDatabase(async (client) => {
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO "GitHubAttachment" (id,"workspaceId","projectId","taskId","sessionId",kind,"repositoryId","accountId","repositoryName","branchName","initialTipSha","targetKey","connectionRevision","creationKey","creationFingerprint","createdBy")
 SELECT gen_random_uuid(),p."workspaceId",p.id,$2::uuid,$3::uuid,'BRANCH','44','33','Synthetic/Repo',$4,$5,$6,1,gen_random_uuid(),$6,u.id
 FROM "Project" p JOIN "Workspace" w ON w.id=p."workspaceId" JOIN "User" u ON u.id=w."ownerId" WHERE p.id=$1::uuid AND u.email=$7 RETURNING id`,
      [
        projectId,
        "taskId" in parent ? parent.taskId : null,
        "sessionId" in parent ? parent.sessionId : null,
        branch,
        sha,
        createHash("sha256").update(branch).digest("hex"),
        E2E_USERS[owner].email,
      ],
    );
    if (!rows[0]) throw new Error("Missing synthetic parent");
    return rows[0].id;
  });
}

export function addGitHubMember(workspaceId: string) {
  return withTestDatabase(async (client) => {
    const { rows } = await client.query<{ userId: string; membershipVersion: string }>(
      `INSERT INTO "WorkspaceMember" ("workspaceId", "userId", role, "updatedAt")
       SELECT w.id, u.id, 'MEMBER', now() FROM "Workspace" w, "User" u, "User" owner
       WHERE w.id = $1 AND w.type = 'TEAM' AND owner.id = w."ownerId"
         AND owner.email = $2 AND u.email = $3
       RETURNING "userId", "membershipVersion"`,
      [workspaceId, E2E_USERS.githubOwner.email, E2E_USERS.githubMember.email],
    );
    if (!rows[0]) throw new Error("Missing GitHub Team member.");
    return rows[0];
  });
}

// There is no project deletion control. Remove only this synthetic project.
export function removeGitHubProject(projectId: string) {
  return withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `DELETE FROM "Project" p USING "Workspace" w, "User" owner
       WHERE p.id = $1 AND p.name = 'Private project' AND p."workspaceId" = w.id
         AND owner.id = w."ownerId" AND owner.email = $2`,
      [projectId, E2E_USERS.githubOwner.email],
    );
    if (rowCount !== 1) throw new Error("Missing synthetic GitHub project.");
  });
}

export function prepareSettingsMember() {
  return withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `INSERT INTO "WorkspaceMember" ("workspaceId", "userId", role, "updatedAt")
       SELECT w.id, u.id, 'MEMBER', now() FROM "Workspace" w, "User" u, "User" owner
       WHERE w.type = 'TEAM' AND owner.id = w."ownerId"
         AND owner.email = $1 AND u.email = $2`,
      [E2E_USERS.settingsOwner.email, E2E_USERS.settingsMember.email],
    );
    if (rowCount !== 1) throw new Error("Missing synthetic Team membership.");
    const removed = await client.query(
      `DELETE FROM "Workspace" w USING "User" u
       WHERE w."ownerId" = u.id AND u.email = $1 AND w.type = 'PERSONAL'`,
      [E2E_USERS.settingsMember.email],
    );
    if (removed.rowCount !== 1) throw new Error("Missing synthetic Personal workspace.");
  });
}

export function setSettingsTokenLimit(projectId: string) {
  return withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `INSERT INTO "ProjectTerminalToken" (id, "workspaceId", "projectId", "userId", digest, "createdAt","expiresAt","revokedAt")
       SELECT gen_random_uuid(), w.id, p.id, u.id, decode(repeat('00',32),'hex'), now(), now()+interval '30 days', CASE WHEN n > 20 THEN now() END
       FROM "Project" p JOIN "Workspace" w ON w.id=p."workspaceId" JOIN "User" u ON u.id=w."ownerId"
       CROSS JOIN generate_series(1,101) AS n
       WHERE p.id=$1 AND u.email=$2 AND w.type='PERSONAL'`,
      [projectId, E2E_USERS.settingsLimits.email],
    );
    if (rowCount !== 101) throw new Error("Missing synthetic project.");
  });
}

export function seedDirectory(workspaceId: string, team = false) {
  return withTestDatabase(async (client) => {
    const owner = team ? E2E_USERS.directoryOwner : E2E_USERS.directoryPersonal;
    const names = [
      "Orbit dashboard",
      "Atlas platform",
      "Zenith mobile",
      "Field notes",
      "Signal studio",
      "Northwind",
      "Calendar sync",
      "River maps",
      "Library",
      "Press kit",
      "Wayfinder",
      "Beacon",
      "Search engine",
    ];
    const { rows } = await client.query<{ id: string; name: string }>(
      `INSERT INTO "Project" (id,"workspaceId","creationKey",name,"createdAt","updatedAt",icon,color)
       SELECT gen_random_uuid(),w.id,gen_random_uuid(), n,
        now() - (CASE WHEN i=1 THEN 2 WHEN i=2 THEN 1 ELSE i END) * interval '1 day',
        now() - i * interval '1 hour',
        (ARRAY['orbit','layers','sun','folders','activity','grid-2x2'])[i],
        (ARRAY['purple','blue','gold','orange','mint','pink'])[i]
       FROM "Workspace" w JOIN "User" u ON u.id=w."ownerId"
       CROSS JOIN unnest($3::text[]) WITH ORDINALITY AS sample(n,i)
       WHERE w.id=$1 AND u.email=$2 RETURNING id,name`,
      [workspaceId, owner.email, team ? names.slice(0, 6) : names],
    );
    const project = rows.find((p) => p.name === names[0]);
    if (!project) throw new Error("Missing synthetic project");
    await client.query(
      `INSERT INTO "Task" (id,"workspaceId","projectId","creationKey",title,type,status,"updatedAt")
     SELECT gen_random_uuid(),$1,p.id,gen_random_uuid(),'Task '||i,'BUG',
     (CASE WHEN i<3 THEN 'DONE' WHEN i=3 THEN 'IN_PROGRESS' ELSE 'TODO' END)::"TaskStatus",now()
     FROM "Project" p CROSS JOIN generate_series(1,4) i WHERE p."workspaceId"=$1`,
      [workspaceId],
    );
    await client.query(
      `UPDATE "Project" SET "budgetAmount"=1500, "budgetCurrency"='USD' WHERE id=$1`,
      [project.id],
    );
    const entryId = randomUUID();
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO "TimeEntry"
      (id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt")
      VALUES ($1,$2,$3,gen_random_uuid(),'2024-01-03T08:00:00Z','2024-01-03T11:00:00Z',true,now())`,
      [entryId, workspaceId, project.id],
    );
    await client.query(
      `INSERT INTO "TimeEntryPriceSegment"
      ("workspaceId","entryId","startsAt","endsAt","rateAmount",currency,"rateRevision")
      VALUES ($1,$2,'2024-01-03T08:00:00Z','2024-01-03T09:00:00Z',75,'USD',1),
      ($1,$2,'2024-01-03T09:00:00Z','2024-01-03T10:00:00Z',30,'EUR',2),
      ($1,$2,'2024-01-03T10:00:00Z','2024-01-03T11:00:00Z',null,null,null)`,
      [workspaceId, entryId],
    );
    await client.query("COMMIT");
    await client.query(
      `INSERT INTO "ProjectGitHubRepository"
         ("workspaceId", "projectId", "revision", "binding", "repositoryId", "name", "url", "verifiedAt")
       VALUES ($1,$2,1,$3,'44','Synthetic/Repo','https://github.com/Synthetic/Repo',now())`,
      [workspaceId, project.id, "a".repeat(64)],
    );
    if (team)
      await client.query(
        `INSERT INTO "WorkspaceMember" ("workspaceId","userId",role,"updatedAt","shareWorkStatus","shareWorkProject")
      SELECT $1,id,'MEMBER',now(),true,true FROM "User" WHERE email=$2`,
        [workspaceId, E2E_USERS.directoryMember.email],
      );
    return project.id;
  });
}

export function seedTaskPages(
  user:
    | "taskMember"
    | "timeMember"
    | "manualMember"
    | "taskWriter"
    | "taskCreate"
    | "taskLost"
    | "taskRepeat"
    | "taskExpiry"
    | "taskNavigate"
    | "taskDelay"
    | "taskDraft"
    | "teamPageMember"
    | "taskReader"
    | "taskNetwork"
    | "taskPaging"
    | "taskMove"
    | "taskRemoved",
) {
  return withTestDatabase(async (db) => {
    const email = E2E_USERS[user].email;
    async function project(owner: string, name: string, team = false) {
      const { rows } = await db.query<{ id: string; workspaceId: string }>(
        `INSERT INTO "Project" (id,"workspaceId","creationKey",name,"updatedAt",color,icon)
         SELECT gen_random_uuid(),w.id,gen_random_uuid(),$2,now(),'mint','orbit'
         FROM "Workspace" w JOIN "User" u ON u.id=w."ownerId"
         WHERE u.email=$1 AND w.type::text=$3 AND ($3='PERSONAL' OR w.name='Atlas Studio') RETURNING id,"workspaceId"`,
        [owner, name, team ? "TEAM" : "PERSONAL"],
      );
      return rows[0]!;
    }
    async function tasks(projectId: string, titles: string[]) {
      await db.query(
        `INSERT INTO "Task" (id,"workspaceId","projectId","creationKey",title,type,priority,status,"updatedAt","createdAt","archivedAt")
         SELECT gen_random_uuid(),p."workspaceId",p.id,gen_random_uuid(),title,
         (CASE WHEN i%2=0 THEN 'BUG' ELSE 'FEATURE' END)::"TaskType",
         (CASE WHEN i=2 THEN 'HIGH' WHEN i=3 THEN 'LOW' ELSE 'NORMAL' END)::"TaskPriority",
         (CASE WHEN i=2 THEN 'IN_PROGRESS' WHEN i=3 THEN 'DONE' ELSE 'TODO' END)::"TaskStatus",
         now()-i*interval '1 hour',now()-(100-i)*interval '1 day',
         CASE WHEN title='Archive old colors' THEN now() END
         FROM "Project" p CROSS JOIN unnest($2::text[]) WITH ORDINALITY AS sample(title,i)
         WHERE p.id=$1`,
        [projectId, titles],
      );
    }
    const personal = await project(email, "Field notes");
    await tasks(personal.id, [
      "Plan field research",
      "Fix map labels",
      "Review notes",
      "Archive old colors",
      ...Array.from(
        {
          length:
            user === "taskPaging" || user === "taskMove" ? 21 : user === "taskRemoved" ? 18 : 0,
        },
        (_, i) => "Survey " + (i + 1),
      ),
    ]);
    await db.query(
      `INSERT INTO "TaskPullRequestLink" (id,"workspaceId","projectId","taskId","creationKey","creationFingerprint",url,"updatedAt")
      SELECT gen_random_uuid(),"workspaceId","projectId",id,gen_random_uuid(),repeat('a',64),'https://github.com/synthetic/maps/pull/'||i,now()
      FROM "Task" CROSS JOIN generate_series(21,24) i WHERE "projectId"=$1 AND title='Fix map labels'`,
      [personal.id],
    );
    if (
      user !== "taskDraft" &&
      user !== "taskMember" &&
      user !== "timeMember" &&
      user !== "manualMember" &&
      user !== "teamPageMember" &&
      user !== "taskReader" &&
      user !== "taskRemoved"
    )
      return personal;
    const owner =
      E2E_USERS[
        user === "teamPageMember"
          ? "teamPageOwner"
          : user === "manualMember"
            ? "manualOwner"
            : user === "timeMember"
              ? "timeOwner"
              : user === "taskDraft"
                ? "taskDraftOwner"
                : user === "taskMember"
                  ? "taskManager"
                  : user === "taskRemoved"
                    ? "taskTransfer"
                    : "taskLead"
      ].email;
    await tasks((await project(owner, "Private roadmap")).id, ["Private launch plans"]);
    await db.query(
      `WITH teams AS (
      INSERT INTO "Workspace" (id,name,slug,type,"ownerId","updatedAt")
      SELECT gen_random_uuid(),n,'t-'||gen_random_uuid(),'TEAM',u.id,now() FROM "User" u,
      unnest(ARRAY['Atlas Studio','River Studio']) n WHERE u.email=$1 RETURNING id,"ownerId")
      INSERT INTO "WorkspaceMember" ("workspaceId","userId",role,"updatedAt")
      SELECT id,"ownerId",'OWNER',now() FROM teams`,
      [owner],
    );
    const team = await project(owner, "Atlas mobile", true);
    await db.query(
      `INSERT INTO "WorkspaceMember" ("workspaceId","userId",role,"updatedAt")
      SELECT $1,id,'MEMBER',now() FROM "User" WHERE email=$2`,
      [team.workspaceId, email],
    );
    await tasks(team.id, [
      "Design a route planner",
      "Repair offline sync",
      "Publish beta notes",
      "Check sign-in",
      "Translate the guide",
    ]);
    await db.query(
      `INSERT INTO "TeamTaskAssignment" ("workspaceId","projectId","taskId","userId")
      SELECT t."workspaceId",t."projectId",t.id,u.id FROM "Task" t,"User" u
      WHERE t."projectId"=$1 AND u.email=$2 AND title IN ('Design a route planner','Repair offline sync','Publish beta notes')`,
      [team.id, email],
    );
    return team;
  });
}
export function archiveSurvey(projectId: string, title: string) {
  return withTestDatabase(async (db) => {
    const { rowCount } = await db.query(
      'UPDATE "Task" SET "archivedAt"=now() WHERE "projectId"=$1 AND title=$2',
      [projectId, title],
    );
    if (rowCount !== 1) throw new Error("Missing survey task");
  });
}

export function moveSurvey(projectId: string, title: string, status: "IN_PROGRESS" | "DONE") {
  return withTestDatabase(async (db) => {
    const { rowCount } = await db.query(
      'UPDATE "Task" SET status=$3, revision=revision+1, "updatedAt"=now() WHERE "projectId"=$1 AND title=$2',
      [projectId, title, status],
    );
    if (rowCount !== 1) throw new Error("Missing survey task");
  });
}

export function seedWorkHistory(
  workspace: string,
  mode: "team" | "sessionTeam" | "personal" | "pages" | "timer" | "manual",
) {
  return withTestDatabase(async (db) => {
    const projectId = randomUUID(),
      taskId = randomUUID();
    const detail = mode === "sessionTeam";
    const team = mode === "team" || detail;
    await db.query("BEGIN");
    await db.query(
      `INSERT INTO "Project"(id,"workspaceId","creationKey",name,"updatedAt",color,icon)
 VALUES($1,$2,gen_random_uuid(),'Atlas mobile',now(),'mint','orbit')`,
      [projectId, workspace],
    );
    if (!team) {
      await db.query(
        `INSERT INTO "Project"(id,"workspaceId","creationKey",name,"updatedAt","archivedAt")
 VALUES(gen_random_uuid(),$1,gen_random_uuid(),'Atlas mobile',now(),null),
 (gen_random_uuid(),$1,gen_random_uuid(),'Release notes',now(),now())`,
        [workspace],
      );
    }
    await db.query(
      `INSERT INTO "Task"(id,"workspaceId","projectId","creationKey",title,type,"updatedAt")
 VALUES($1,$2,$3,gen_random_uuid(),'Review the map','FEATURE',now())`,
      [taskId, workspace, projectId],
    );
    const work = async (
      user: string | null,
      title: string,
      intervals: [string, string, string | null | false][],
    ) => {
      const key = randomUUID(),
        id = randomUUID();
      if (title) {
        await db.query(
          `INSERT INTO "ProjectTimerRequest" ("workspaceId","requestKey","projectId","inputRevision",action,"timerUserId","memberRequestKey")
 VALUES($1,$2,$3,0,'start',$4,$5)`,
          [workspace, key, projectId, user, user ? randomUUID() : null],
        );
        await db.query(
          `INSERT INTO "CompletedTimerSession"(id,"workspaceId","projectId","startRequestKey","stoppedAt",description,"taskId")
 VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [id, workspace, projectId, key, intervals.at(-1)![1], title, team ? null : taskId],
        );
      }
      for (const [from, to, currency] of intervals) {
        const entry = randomUUID();
        await db.query(
          `INSERT INTO "TimeEntry"(id,"workspaceId","projectId","creationKey","timerUserId","completedSessionId","startsAt","endsAt",billable,"updatedAt",description)
 VALUES($1,$2,$3,gen_random_uuid(),$4,$5,$6,$7,$8,now(),$9)`,
          [
            entry,
            workspace,
            projectId,
            user,
            title ? id : null,
            from,
            to,
            currency !== false,
            title ? null : "Prepare launch notes",
          ],
        );
        if (currency !== false)
          await db.query(
            `INSERT INTO "TimeEntryPriceSegment"("workspaceId","entryId","startsAt","endsAt","rateAmount",currency,"rateRevision")
 VALUES($1,$2,$3,$4,$5,$6,$7)`,
            [workspace, entry, from, to, currency ? 60 : null, currency, currency ? 1 : null],
          );
      }
    };
    if (team) {
      for (const [index, account, title] of [
        [0, detail ? E2E_USERS.sessionOwner : E2E_USERS.historyOwner, "Owner design review"],
        [1, detail ? E2E_USERS.sessionPeer : E2E_USERS.historySecond, "Second release plan"],
        [2, detail ? E2E_USERS.sessionRecorder : E2E_USERS.historyMember, "Update search results"],
      ] as const) {
        const {
          rows: [user],
        } = await db.query<{ id: string }>('SELECT id FROM "User" WHERE email=$1', [account.email]);
        if (index)
          await db.query(
            `INSERT INTO "WorkspaceMember" ("workspaceId","userId",role,"updatedAt") VALUES($1,$2,'MEMBER',now())`,
            [workspace, user!.id],
          );
        const start = Date.now() - 86400000;
        await work(user!.id, title, [
          [
            new Date(Math.floor(start / 1000) * 1000).toISOString(),
            new Date(Math.floor(start / 1000) * 1000 + 1800000).toISOString(),
            detail && index === 0 ? null : "EUR",
          ],
        ]);
      }
    } else if (mode !== "timer") {
      await work(null, "Night survey", [
        ["2024-03-30T21:30Z", "2024-03-30T22:30Z", "EUR"],
        ["2024-03-31T00:30Z", "2024-03-31T01:30Z", "USD"],
        ["2024-03-31T01:45Z", "2024-03-31T02:00Z", false],
      ]);
      await work(null, "", [["2024-03-31T20:45Z", "2024-03-31T21:15Z", null]]);
    }
    // The completed session used revision zero to start. A new start must have a later revision.
    if (mode === "manual")
      await db.query('INSERT INTO "ProjectTimer" ("workspaceId", revision) VALUES ($1, 2)', [
        workspace,
      ]);
    if (mode === "pages" || team)
      await db.query(
        `INSERT INTO "TimeEntry"(id,"workspaceId","projectId","creationKey","startsAt","endsAt",billable,"updatedAt",description)
 SELECT gen_random_uuid(),$1,$2,gen_random_uuid(),'2024-03-31T10:00Z'::timestamptz+i*interval '1 minute','2024-03-31T10:01Z'::timestamptz+i*interval '1 minute',false,now(),'Test route '||i FROM generate_series(1,51) i`,
        [workspace, projectId],
      );
    await db.query("COMMIT");
    return { projectId, taskId };
  });
}

export function seedLegacySession(workspaceId: string, projectId: string) {
  return withTestDatabase(async (db) => {
    const id = randomUUID();
    await db.query(
      `WITH request AS (
INSERT INTO "ProjectTimerRequest" ("workspaceId","requestKey","projectId","inputRevision",action)
VALUES ($1,gen_random_uuid(),$2,0,'start') RETURNING "requestKey")
INSERT INTO "CompletedTimerSession"(id,"workspaceId","projectId","startRequestKey","stoppedAt")
SELECT $3,$1,$2,"requestKey",'2024-03-30T12:00Z' FROM request`,
      [workspaceId, projectId, id],
    );
    return id;
  });
}

export function changeInvoicedInterval(entryId: string) {
  return withTestDatabase(async (db) => {
    const result = await db.query('UPDATE "TimeEntry" SET revision=revision+1 WHERE id=$1', [
      entryId,
    ]);
    if (result.rowCount !== 1) throw new Error("Missing session interval");
  });
}

// The connector has no error signal. Use synthetic receipts for error and date filters.
export function seedAlertEvents(
  deviceId: string,
  at: Date,
  count = 1,
  session: string = randomUUID(),
  kind = "error",
) {
  return withTestDatabase(async (client) => {
    const { rowCount } = await client.query(
      `
      INSERT INTO "HerdrAlert" ("workspaceId","deviceId","agentSessionId","agentType",provider,kind,
        "receiptId",position,"observedAt","receivedAt")
      SELECT d."workspaceId",d.id,$1,'opencode','herdr-core',$2,gen_random_uuid(),1,$3,$3
      FROM "HerdrDevice" d CROSS JOIN generate_series(1,$4::int)
      WHERE d.id=$5`,
      [session, kind, at, count, deviceId],
    );
    if (rowCount !== count) throw new Error("Missing synthetic alerts.");
  });
}

export function setDeviceOffline(id: string) {
  return withTestDatabase(async (db) => {
    await db.query(`UPDATE "HerdrDevice" SET "freshAt"=now()-interval '2 minutes' WHERE id=$1`, [
      id,
    ]);
  });
}
