import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { EXPECTED_FEEDBACK_UPDATED_AT_HEADER } from "@devws/contracts/feedback-values";
import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { PATCH as changeDisplayName } from "@/app/api/v1/me/route";
import { PATCH as renameTeamWorkspace } from "@/app/api/v1/workspaces/[id]/route";
import { PATCH as changePreferences } from "@/app/api/v1/me/preferences/route";
import { PATCH as setOnboardingPreference } from "@/app/api/v1/account/onboarding/route";
import {
  GET as getFeedback,
  PATCH as triageFeedback,
} from "@/app/api/v1/admin/feedback/[feedbackId]/route";
import { POST as submitFeedback } from "@/app/api/v1/feedback/route";
import { GET as personalExport } from "@/app/api/v1/account/export.zip/route";
import { GET as workspaceExport } from "@/app/api/v1/workspaces/[id]/export.zip/route";
import { POST as link } from "@/app/api/v1/workspaces/[id]/herdr-monitoring/associations/route";
import { POST as intake } from "@/app/api/v1/herdr/intake/route";
import { POST as createProfile } from "@/app/api/v1/workspaces/[id]/herdr-profiles/route";
import { POST as changeAssignments } from "@/app/api/v1/workspaces/[id]/herdr-profiles/assignments/route";
import {
  PATCH as updateProfile,
  DELETE as deleteProfile,
} from "@/app/api/v1/workspaces/[id]/herdr-profiles/[profileId]/route";
import { POST as enrollDevice } from "@/app/api/v1/workspaces/[id]/herdr-devices/route";
import { PATCH as renameDevice } from "@/app/api/v1/workspaces/[id]/herdr-devices/[deviceId]/route";
import { POST as createClient } from "@/app/api/v1/workspaces/[id]/clients/route";
import { PATCH as patchInvoice } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/route";
import { POST as recordPayment } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/payments/route";
import { POST as createInvoice } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/route";
import { PATCH as updateProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import { POST as createTask } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/route";
import { POST as createEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { POST as createProject } from "@/app/api/v1/workspaces/[id]/projects/route";
import { PATCH as editSession } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/completed-timer-sessions/[sessionId]/route";
import { PATCH as updateTimer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { PrismaClient } from "@/generated/prisma/client";
import { getDb, poolConfig } from "@/lib/db";
import {
  changeGitHubRepository,
  readGitHubRepository,
  readGitHubBranches,
} from "@/modules/github-repositories";
import { fakeApp, installation, issued, lookup, repo } from "../setup/github-app";
import { callback, readFlow, writeFlow } from "@/modules/github-repositories/flow";
import { configureGitHubPilot, mockGitHub } from "../setup/github-pilot";
import { readOnboardingSteps } from "@/modules/onboarding";
import { assertConnectedToTestDatabase, databaseIdentity } from "../../prisma/db-target-guard";
import { identifier } from "../../scripts/app-db-role";
import { grantProductionRoles } from "../../scripts/grant-production-roles";
import { provisionSelfHostRuntime } from "../../scripts/self-host-runtime-role";
import { saveFinishedDays } from "@/modules/herdr/history-store";
import { herdrBaseline } from "../fixtures/herdr-monitoring";
import { apiRequest } from "../setup/api-request";
import {
  authRequest,
  BASE_URL,
  readCapturedMail,
  SESSION_COOKIE,
  sessionCookie,
} from "../setup/auth-request";
import { exportFiles } from "../setup/export-zip";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const operatorUrl = process.env.TEST_DATABASE_URL!;
const operator = new Client(poolConfig(operatorUrl));
let fixtureDb: PrismaClient;
let runtimeDb: PrismaClient | undefined;
let runtimeUrl: string;
let runtimeProvisioned = false;
let createdRole = false;
let restorePublicExecute = false;
let publicRoutines: string[] = [];

beforeAll(async () => {
  const identity = databaseIdentity(operatorUrl);
  if (!["127.0.0.1", "::1", "localhost"].includes(identity.host)) {
    throw new Error("Runtime role tests require an isolated loopback test database.");
  }
  await operator.connect();
  const { rows } = await operator.query<{
    name: string;
    missing: boolean;
    publicExecute: boolean;
    publicRoutines: string[];
  }>(`
    SELECT current_database() AS name, to_regrole('devws_app_runtime') IS NULL AS missing,
      EXISTS (SELECT FROM aclexplode(coalesce(d.defaclacl, acldefault('f', r.oid)))
        WHERE grantee = 0 AND privilege_type = 'EXECUTE') AS "publicExecute",
      ARRAY(SELECT p.oid::regprocedure::text FROM pg_proc p
        WHERE p.pronamespace = 'public'::regnamespace AND EXISTS (
          SELECT FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner)))
          WHERE grantee = 0 AND privilege_type = 'EXECUTE'
        )) AS "publicRoutines"
    FROM pg_roles r LEFT JOIN pg_default_acl d
      ON d.defaclrole = r.oid AND d.defaclnamespace = 0 AND d.defaclobjtype = 'f'
    WHERE r.rolname = current_user
  `);
  assertConnectedToTestDatabase(rows[0]!.name);
  restorePublicExecute = rows[0]!.publicExecute;
  publicRoutines = rows[0]!.publicRoutines;
  const oldPassword = randomBytes(32).toString("hex");
  await provisionSelfHostRuntime(operator, identity.database, oldPassword);
  runtimeProvisioned = true;
  createdRole = rows[0]!.missing;

  const url = new URL(operatorUrl);
  url.username = "devws_app_runtime";
  url.password = oldPassword;
  const oldLogin = new Client(poolConfig(url.toString()));
  await oldLogin.connect();
  await oldLogin.end();

  await operator.query(`
    ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON ROUTINES TO PUBLIC;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON ROUTINES TO devws_app_runtime;
    CREATE FUNCTION public.runtime_role_test_default() RETURNS integer LANGUAGE sql AS 'SELECT 1';
    GRANT EXECUTE ON FUNCTION public.merge_outbox_unhealthy(uuid[]) TO devws_app_runtime;
    CREATE SEQUENCE public.runtime_role_test_sequence;
    GRANT USAGE, SELECT, UPDATE ON SEQUENCE public.runtime_role_test_sequence TO PUBLIC;
    GRANT USAGE, SELECT, UPDATE ON SEQUENCE public.runtime_role_test_sequence TO devws_app_runtime;
  `);

  const newPassword = randomBytes(32).toString("hex");
  await provisionSelfHostRuntime(operator, identity.database, newPassword);
  const staleLogin = new Client(poolConfig(url.toString()));
  try {
    await expect(staleLogin.connect()).rejects.toMatchObject({ code: "28P01" });
  } finally {
    await staleLogin.end();
  }
  url.password = newPassword;
  runtimeUrl = url.toString();
  await operator.query(
    "CREATE FUNCTION public.runtime_role_test_new() RETURNS integer LANGUAGE sql AS 'SELECT 1'",
  );
  fixtureDb = new PrismaClient({ adapter: new PrismaPg(poolConfig(operatorUrl)) });
  await resetTestDatabase(fixtureDb);
  vi.stubEnv("DATABASE_URL", runtimeUrl);
  runtimeDb = getDb();
});

afterAll(async () => {
  await runtimeDb?.$disconnect();
  await fixtureDb?.$disconnect();
  vi.unstubAllEnvs();
  try {
    if (runtimeProvisioned) {
      await operator.query(`
        DROP FUNCTION IF EXISTS public.runtime_role_test_default(), public.runtime_role_test_new();
        DROP SEQUENCE IF EXISTS public.runtime_role_test_sequence;
        REVOKE EXECUTE ON FUNCTION public.merge_outbox_unhealthy(uuid[]) FROM devws_app_runtime;
        ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON ROUTINES FROM devws_app_runtime;
        ALTER DEFAULT PRIVILEGES ${restorePublicExecute ? "GRANT EXECUTE ON ROUTINES TO" : "REVOKE EXECUTE ON ROUTINES FROM"} PUBLIC;
      `);
      if (publicRoutines.length) {
        await operator.query(`GRANT EXECUTE ON ROUTINE ${publicRoutines.join(", ")} TO PUBLIC`);
      }
    }
    if (createdRole) {
      await operator.query("DROP OWNED BY devws_app_runtime; DROP ROLE devws_app_runtime");
    }
  } finally {
    await operator.end();
  }
});

it("uses the restricted login for registration, project work, time tracking and invoice payments", async () => {
  const db = runtimeDb!;
  expect(await db.$queryRaw`SELECT session_user::text AS role`).toEqual([
    { role: "devws_app_runtime" },
  ]);

  const { userId, cookie } = await createSignedInUser(db, "runtime-writes@example.com");
  expect(
    await db.user.findUniqueOrThrow({ where: { id: userId }, select: { platformRole: true } }),
  ).toEqual({ platformRole: "USER" });
  const { id } = await db.workspace.findFirstOrThrow({ where: { ownerId: userId } });

  async function write(
    handler: Parameters<typeof apiRequest>[0],
    suffix: string,
    body: object,
    status: number,
    params: Record<string, string> = {},
    method = "POST",
  ) {
    const response = await apiRequest(handler, `/workspaces/${id}${suffix}`, {
      method,
      cookie,
      params: { id, ...params },
      headers: { origin: BASE_URL, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    expect(response.status, suffix).toBe(status);
    return result.data;
  }

  const device = await write(enrollDevice, "/herdr-devices", { enroll: true, name: "Desk" }, 201);
  expect(device.name).toBe("Desk");
  const renamed = await write(
    renameDevice,
    "/herdr-devices/" + device.id,
    { name: "Laptop" },
    200,
    { deviceId: device.id },
    "PATCH",
  );
  expect(renamed.name).toBe("Laptop");
  const project = await write(
    createProject,
    "/projects",
    { name: "Synthetic project", creationKey: randomUUID() },
    201,
  );
  const projectId = project.id as string;
  const baseline = herdrBaseline([randomUUID()]);
  baseline.observations[0]!.projectId = projectId;
  baseline.durableSessions = true;
  baseline.observations[0]!.slotId = "a".repeat(64);
  const accepted = await apiRequest(intake, "/herdr/intake", {
    method: "POST",
    headers: { authorization: "Bearer " + device.credential, "content-type": "application/json" },
    body: JSON.stringify(baseline),
  });
  expect(accepted.status).toBe(204);
  const where = { workspaceId: id, deviceId: device.id };
  expect(await db.herdrAgentSession.count({ where })).toBe(1);
  expect(await db.herdrAssociation.findMany({ where })).toMatchObject([
    { projectId, automatic: true },
  ]);
  await write(
    link,
    "/herdr-monitoring/associations",
    {
      agent: {
        deviceId: device.id,
        streamId: baseline.streamId,
        agentSessionId: baseline.observations[0]!.agentSessionId,
      },
      target: { type: "project", projectId },
    },
    201,
  );
  expect(await db.herdrAssociation.findMany({ where })).toMatchObject([
    { projectId, automatic: false },
  ]);
  await expect(db.herdrAgentSession.updateMany({ where, data: { ended: true } })).rejects.toThrow();

  const profile = await write(createProfile, "/herdr-profiles", { name: "Pilot" }, 201);
  const params = { profileId: profile.id };
  await write(
    changeAssignments,
    "/herdr-profiles/assignments",
    {
      action: "assign",
      ...params,
      deviceId: device.id,
      firstStreamId: baseline.streamId,
      agentSessionId: baseline.observations[0]!.agentSessionId,
      assignmentRevision: 0,
    },
    200,
  );
  const pathProfile = "/herdr-profiles/" + profile.id;
  await write(updateProfile, pathProfile, { revision: 1, archived: true }, 200, params, "PATCH");
  await write(deleteProfile, pathProfile, { revision: 2 }, 409, params, "DELETE");
  const released = await db.herdrAgentSession.findFirstOrThrow({ where });
  expect(released.releasedAt).toBeInstanceOf(Date);
  for (const data of [{ firstAcceptedAt: new Date(0) }, { firstBaselineAt: new Date(0) }]) {
    await expect(db.herdrAgentSession.updateMany({ where, data })).rejects.toThrow();
  }
  await write(
    changeAssignments,
    "/herdr-profiles/assignments",
    {
      action: "remove",
      deviceId: device.id,
      firstStreamId: baseline.streamId,
      agentSessionId: released.agentSessionId,
      assignmentRevision: 2,
    },
    200,
  );
  await write(deleteProfile, pathProfile, { revision: 2 }, 200, params, "DELETE");
  await expect(
    db.herdrAgentProfile.create({
      data: { id: randomUUID(), workspaceId: id, userId, name: "No", role: "WORKER" },
    }),
  ).rejects.toThrow();
  const client = await write(createClient, "/clients", { name: "Synthetic client" }, 201);
  const scope = { projectId };
  const path = `/projects/${projectId}`;
  expect(project).toMatchObject({ color: null, icon: null });
  const marked = await write(
    updateProject,
    path,
    { revision: project.revision, color: "orange", icon: "orbit" },
    200,
    scope,
    "PATCH",
  );
  expect(marked).toMatchObject({ color: "orange", icon: "orbit", revision: 1 });
  expect(
    await db.$queryRaw`
    SELECT column_name::text, array_agg(privilege_type::text ORDER BY privilege_type) AS rights
    FROM information_schema.column_privileges
    WHERE table_schema = 'public' AND table_name = 'Project' AND grantee = current_user
      AND column_name IN ('color', 'icon')
    GROUP BY column_name ORDER BY column_name
  `,
  ).toEqual(
    ["color", "icon"].map((column_name) => ({
      column_name,
      rights: ["INSERT", "SELECT", "UPDATE"],
    })),
  );
  await write(
    updateProject,
    path,
    { revision: marked.revision, clientId: client.id },
    200,
    scope,
    "PATCH",
  );
  const task = await write(
    createTask,
    `${path}/tasks`,
    { title: "Synthetic task", type: "BUG", creationKey: randomUUID() },
    201,
    scope,
  );

  const start = await write(
    updateTimer,
    "/timer",
    {
      action: "start",
      taskId: task.id,
      description: "Started",
      revision: 0,
      projectId,
      requestKey: randomUUID(),
    },
    200,
    {},
    "PATCH",
  );
  await fixtureDb.$executeRaw`
    UPDATE "ProjectTimer"
    SET "runningSince" = "runningSince" - interval '1 second',
        "lastTransitionAt" = "lastTransitionAt" - interval '1 second'
    WHERE "workspaceId" = ${id}::uuid
  `;
  await write(
    updateTimer,
    "/timer",
    {
      action: "stop",
      revision: start.revision,
      requestKey: randomUUID(),
    },
    200,
    {},
    "PATCH",
  );

  const steps = await readOnboardingSteps(
    { authMethod: "session", userId, sessionId: randomUUID() },
    id,
  );
  expect(steps.find((step) => step.id === "timer")).toMatchObject({ done: true });
  expect(
    await db.$queryRaw`
    SELECT has_column_privilege('public."CompletedTimerSession"', 'webStartedAndStopped', 'UPDATE') AS update,
           has_function_privilege('public.mark_completed_web_timer_session()', 'EXECUTE') AS execute
  `,
  ).toEqual([{ update: false, execute: false }]);

  const linked = await db.timeEntry.findFirstOrThrow({
    where: { workspaceId: id, completedSessionId: { not: null } },
    select: { completedSessionId: true },
  });
  expect(
    await db.completedTimerSession.count({
      where: { workspaceId: id, id: linked.completedSessionId! },
    }),
  ).toBe(1);
  const sessionId = linked.completedSessionId!;
  expect(
    await write(
      editSession,
      `${path}/completed-timer-sessions/${sessionId}`,
      { revision: 0, description: "Saved" },
      200,
      { ...scope, sessionId },
      "PATCH",
    ),
  ).toMatchObject({ task: { id: task.id }, revision: 1, description: "Saved" });
  // Give the historical entry a rate in effect on its start date.
  await fixtureDb.projectRate.create({
    data: {
      workspaceId: id,
      projectId,
      revision: 1,
      effectiveAt: new Date("2025-01-01T00:00:00Z"),
      amount: "12.00",
      currency: "EUR",
    },
  });
  const entry = await write(
    createEntry,
    `${path}/time-entries`,
    {
      startsAt: "2025-01-02T00:00:00Z",
      endsAt: "2025-01-02T01:00:00Z",
      billable: true,
      creationKey: randomUUID(),
    },
    201,
    scope,
  );
  const invoice = await write(
    createInvoice,
    `${path}/invoices`,
    {
      clientId: client.id,
      entryIds: [entry.id],
    },
    201,
    scope,
  );
  const invoiceId = invoice.id as string;
  const invoicePath = `${path}/invoices/${invoiceId}`;
  await write(
    patchInvoice,
    invoicePath,
    {
      action: "update",
      dueDate: "9999-12-31",
      lines: [{ sourceEntryId: entry.id, text: "Approved work" }],
    },
    200,
    { projectId, invoiceId },
    "PATCH",
  );
  await write(
    patchInvoice,
    invoicePath,
    { action: "finalize" },
    200,
    { projectId, invoiceId },
    "PATCH",
  );
  await expect(
    db.$executeRaw`UPDATE "Invoice" SET "dueDate" = NULL WHERE id = ${invoiceId}::uuid`,
  ).rejects.toMatchObject({
    meta: { driverAdapterError: { cause: { code: "23514" } } },
  });
  await expect(
    db.$executeRaw`UPDATE "InvoiceLine" SET "text" = 'Changed' WHERE "invoiceId" = ${invoiceId}::uuid`,
  ).rejects.toMatchObject({
    meta: { driverAdapterError: { cause: { code: "23514" } } },
  });
  expect(
    await db.$queryRaw`
    SELECT column_name FROM information_schema.column_privileges
    WHERE table_schema = 'public' AND table_name = 'InvoiceLine' AND grantee = current_user AND privilege_type = 'UPDATE'
  `,
  ).toEqual([{ column_name: "text" }]);
  const updates = await db.$queryRaw`
    SELECT column_name FROM information_schema.column_privileges
    WHERE table_schema = 'public' AND table_name = 'Invoice' AND grantee = current_user AND privilege_type = 'UPDATE'
    ORDER BY column_name`;
  expect(updates).toEqual(
    ["dueDate", "finalizedAt", "number"].map((column_name) => ({ column_name })),
  );
  await write(
    recordPayment,
    `${invoicePath}/payments`,
    {
      amount: "1.00",
      paymentDate: "2025-01-02",
      requestId: randomUUID(),
    },
    201,
    { projectId, invoiceId },
  );

  const account = await exportFiles(
    await apiRequest(personalExport, "/account/export.zip", { cookie }),
  );
  expect(JSON.parse(account["timeEntries.json"]!)).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: entry.id })]),
  );
  const archive = await exportFiles(
    await apiRequest(workspaceExport, `/workspaces/${id}/export.zip`, {
      cookie,
      params: { id },
    }),
  );
  expect(JSON.parse(archive["invoices.json"]!)).toMatchObject([
    { id: invoiceId, total: "12", dueDate: "9999-12-31" },
  ]);
  expect(JSON.parse(archive["invoiceLines.json"]!)).toMatchObject([
    { invoiceId, durationSeconds: "3600", text: "Approved work" },
  ]);
  expect(JSON.parse(archive["payments.json"]!)).toMatchObject([{ invoiceId, amount: "1" }]);
  expect(archive["invoices.csv"]).toContain('"Synthetic project","Synthetic client",EUR,12.00');
});

it("refreshes and deletes a session with the restricted login", async () => {
  const { userId, cookie } = await createSignedInUser(runtimeDb!, "runtime-session@example.com");
  const token = decodeURIComponent(cookie.slice(SESSION_COOKIE.length + 1)).split(".")[0]!;
  const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
  await fixtureDb.session.update({ where: { token }, data: { expiresAt } });

  const refreshed = await authRequest("/get-session", { method: "GET", cookie });
  expect(refreshed.status).toBe(200);
  expect(await refreshed.json()).toMatchObject({ user: { id: userId } });
  const session = await fixtureDb.session.findUniqueOrThrow({ where: { token } });
  expect(session.expiresAt.getTime()).toBeGreaterThan(expiresAt.getTime());

  expect((await authRequest("/sign-out", { cookie, origin: BASE_URL })).status).toBe(200);
  const after = await authRequest("/get-session", { method: "GET", cookie });
  expect(after.status).toBe(200);
  expect(await after.json()).toBeNull();
});

it("removes extra routine and sequence privileges on the second startup", async () => {
  const client = new Client(poolConfig(runtimeUrl));
  try {
    await client.connect();
    for (const statement of [
      "SELECT public.merge_outbox_unhealthy(ARRAY[]::uuid[])",
      "SELECT public.runtime_role_test_default()",
      "SELECT public.runtime_role_test_new()",
      "SELECT last_value FROM public.runtime_role_test_sequence",
      "SELECT nextval('public.runtime_role_test_sequence')",
      "SELECT setval('public.runtime_role_test_sequence', 1)",
    ]) {
      await expect(client.query(statement), statement).rejects.toMatchObject({ code: "42501" });
    }
  } finally {
    await client.end();
  }
});

it("restores column grants after an older setup reinstates table privileges", async () => {
  // The current setup ran in beforeAll. A rollback can restore these former grants
  // without changing the migration ledger.
  await operator.query(`
    GRANT UPDATE ON public."TimeEntry", public."CompletedTimerSession" TO devws_app_runtime;
    GRANT INSERT, UPDATE ON public."User" TO devws_app_runtime;
    GRANT SELECT, INSERT, UPDATE ON public."ProjectGitHubRepository" TO devws_app_runtime;
  `);
  const { database } = databaseIdentity(operatorUrl);
  await provisionSelfHostRuntime(operator, database, new URL(runtimeUrl).password);

  expect(
    (
      await operator.query(`
    SELECT prosecdef, proconfig, has_function_privilege('devws_app_runtime', oid, 'EXECUTE') AS callable
    FROM pg_proc WHERE oid = 'public.clear_previous_timer_details()'::regprocedure
  `)
    ).rows,
  ).toEqual([
    { prosecdef: false, proconfig: ["search_path=pg_catalog, public, pg_temp"], callable: false },
  ]);
  const { rows } = await operator.query(`
    SELECT has_table_privilege('devws_app_runtime', 'public."CompletedTimerSession"', 'UPDATE') AS sessions,
      has_column_privilege('devws_app_runtime', 'public."CompletedTimerSession"', 'description', 'UPDATE') AS details,
      has_table_privilege('devws_app_runtime', 'public."TimeEntry"', 'UPDATE') AS whole,
      has_column_privilege('devws_app_runtime', 'public."TimeEntry"', 'completedSessionId', 'UPDATE') AS link,
      has_column_privilege('devws_app_runtime', 'public."TimeEntry"', 'billable', 'UPDATE') AS billing,
      has_table_privilege('devws_app_runtime', 'public."User"', 'INSERT') AS account,
      has_table_privilege('devws_app_runtime', 'public."ProjectGitHubRepository"', 'SELECT') AS repository
  `);
  expect(rows).toEqual([
    {
      sessions: false,
      details: true,
      whole: false,
      link: false,
      billing: true,
      account: false,
      repository: false,
    },
  ]);
});

it("rejects extra system routine privileges before changing the password", async () => {
  const { database } = databaseIdentity(operatorUrl);
  await operator.query("GRANT EXECUTE ON FUNCTION pg_catalog.pg_stat_reset() TO PUBLIC");
  try {
    await expect(
      provisionSelfHostRuntime(operator, database, randomBytes(32).toString("hex")),
    ).rejects.toThrow("The runtime has unexpected routine grants.");
  } finally {
    await operator.query("REVOKE EXECUTE ON FUNCTION pg_catalog.pg_stat_reset() FROM PUBLIC");
  }
  const client = new Client(poolConfig(runtimeUrl));
  try {
    await client.connect();
  } finally {
    await client.end();
  }
});

it("resets a password through the restricted login", async () => {
  const email = "runtime-reset@example.invalid";
  await createSignedInUser(runtimeDb!, email);
  expect((await authRequest("/request-password-reset", { body: { email } })).status).toBe(200);
  const link = await readCapturedMail("reset", email);
  const token = new URLSearchParams(link.hash.slice(1)).get("token");
  const newPassword = randomBytes(24).toString("base64url");
  expect((await authRequest("/reset-password", { body: { token, newPassword } })).status).toBe(200);
  const signedIn = await authRequest("/sign-in/email", { body: { email, password: newPassword } });
  expect(sessionCookie(signedIn)).toBeDefined();
});

it("revokes the restricted runtime user's session and reset link after changing the address", async () => {
  const email = "runtime-change@example.invalid";
  const user = await createSignedInUser(runtimeDb!, email);
  expect((await authRequest("/request-password-reset", { body: { email } })).status).toBe(200);
  const updated = await runtimeDb!.user.update({
    where: { id: user.userId },
    data: { email: "runtime-changed@example.invalid" },
  });
  expect(updated).toMatchObject({ emailVerified: false, addressVersion: 1 });
  expect(await runtimeDb!.session.count({ where: { userId: user.userId } })).toBe(0);
  expect(await runtimeDb!.authEmailToken.count({ where: { userId: user.userId } })).toBe(0);
});

it("submits and triages feedback with the restricted runtime login", async () => {
  const user = await createSignedInUser(runtimeDb!, "runtime-feedback@example.test");
  const admin = await createSignedInUser(runtimeDb!, "runtime-feedback-admin@example.test");
  await fixtureDb.user.update({ where: { id: admin.userId }, data: { platformRole: "ADMIN" } });
  const headers = { origin: BASE_URL, "content-type": "application/json" };
  const makeSubmission = {
    method: "POST",
    cookie: user.cookie,
    headers,
    body: JSON.stringify({
      category: "BUG",
      message: "Synthetic feedback",
      submissionId: randomUUID(),
    }),
  };
  const submission = await apiRequest(submitFeedback, "/feedback", makeSubmission);
  expect(submission.status).toBe(201);
  const replay = await apiRequest(submitFeedback, "/feedback", makeSubmission);
  expect(replay.status).toBe(200);
  expect(await replay.json()).toEqual(await submission.clone().json());
  const {
    data: { id },
  } = await submission.json();
  const path = `/admin/feedback/${id}`;
  const detail = await apiRequest(getFeedback, path, {
    params: { feedbackId: id },
    cookie: admin.cookie,
  });
  expect(detail.status).toBe(200);
  const {
    data: { updatedAt },
  } = await detail.json();
  const result = await apiRequest(triageFeedback, path, {
    method: "PATCH",
    params: { feedbackId: id },
    cookie: admin.cookie,
    headers: { ...headers, [EXPECTED_FEEDBACK_UPDATED_AT_HEADER]: updatedAt },
    body: JSON.stringify({ status: "TRIAGED", adminNote: "Synthetic note" }),
  });
  expect(result.status).toBe(200);
  expect(await fixtureDb.platformAuditEvent.findFirst({ where: { feedbackId: id } })).toMatchObject(
    {
      actorId: admin.userId,
      targetUserId: user.userId,
      action: "FEEDBACK_STATUS_CHANGED",
      newFeedbackStatus: "TRIAGED",
    },
  );
});

it("creates billing records and updates only the subscription fields with the runtime login", async () => {
  const db = runtimeDb!;
  const user = await fixtureDb.user.create({
    data: { name: "Billing user", email: "runtime-billing@example.test" },
  });
  const customer = await db.billingCustomer.create({
    data: { userId: user.id, stripeCustomerId: "cus_runtime" },
  });
  expect(customer).toMatchObject({
    stripeSubscriptionId: null,
    subscriptionStatus: null,
    currentPeriodEnd: null,
  });
  const subscription = {
    stripeSubscriptionId: "sub_runtime",
    subscriptionStatus: "active",
    currentPeriodEnd: new Date("2027-01-01T00:00:00.123Z"),
  };
  await db.billingCustomer.update({ where: { userId: user.id }, data: subscription });
  expect(
    await db.billingCustomer.findUnique({ where: { stripeCustomerId: "cus_runtime" } }),
  ).toEqual({
    userId: user.id,
    stripeCustomerId: "cus_runtime",
    ...subscription,
  });
  const saved = await db.billingSubscription.create({
    data: { userId: user.id, ...subscription, givesPro: true },
  });
  expect(saved).toMatchObject({ userId: user.id, givesPro: true, deleted: false });
  await db.billingSubscription.upsert({
    where: { stripeSubscriptionId: saved.stripeSubscriptionId, userId: user.id },
    create: { userId: user.id, ...subscription, givesPro: true },
    update: { subscriptionStatus: "canceled", givesPro: false, deleted: true },
  });
  expect(
    await db.billingSubscription.findUnique({
      where: { stripeSubscriptionId: saved.stripeSubscriptionId },
    }),
  ).toMatchObject({ subscriptionStatus: "canceled", givesPro: false, deleted: true });
  const data = { stripeEventId: "evt_runtime", eventType: "customer.subscription.updated" };
  const event = await db.processedStripeEvent.create({ data });
  expect(event.processedAt).toBeInstanceOf(Date);
  expect(await db.processedStripeEvent.createMany({ data, skipDuplicates: true })).toEqual({
    count: 0,
  });
  expect(
    await db.processedStripeEvent.findUnique({ where: { stripeEventId: data.stripeEventId } }),
  ).toEqual(event);
});

it("saves Herdr history with the restricted runtime login", async () => {
  const db = runtimeDb!;
  const { userId } = await createSignedInUser(db, "history-role@example.com");
  const { id: workspaceId } = await db.workspace.findFirstOrThrow({ where: { ownerId: userId } });
  const { id: deviceId } = await db.herdrDevice.create({
    data: { workspaceId, userId, credentialDigest: Buffer.alloc(32) },
    select: { id: true },
  });
  const base = herdrBaseline([randomUUID()]);
  await db.$executeRaw`
    INSERT INTO "HerdrSubmission" ("workspaceId","deviceId","submissionId","streamId",sequence,
      kind,"sentAt",digest,observations,"gapBeforeBaseline")
    VALUES (${workspaceId}::uuid, ${deviceId}::uuid, ${base.submissionId}::uuid,
      ${base.streamId}::uuid,0,'baseline',${new Date(base.sentAt)},${Buffer.alloc(32)},
      ${JSON.stringify(base.observations)}::jsonb,false)`;
  const at = new Date("2025-01-01T12:00:00Z");
  await fixtureDb.herdrSubmission.updateMany({
    where: { deviceId },
    data: {
      sentAt: at,
      receivedAt: at,
      observations: herdrBaseline([randomUUID()], at.toISOString()).observations,
    },
  });
  expect(await saveFinishedDays(deviceId, workspaceId)).toBe(1);
  expect(await db.herdrHistoryDay.count({ where: { deviceId } })).toBe(1);
  expect(await db.herdrHistorySession.count({ where: { deviceId } })).toBe(1);
});

it("gives an existing runtime role the same billing privileges during migration", async () => {
  const schema = `stripe_grants_${randomBytes(6).toString("hex")}`;
  const sql = await readFile(
    "prisma/migrations/20261218141000_stripe_billing/migration.sql",
    "utf8",
  );
  const subscriptions = await readFile(
    "prisma/migrations/20261218193000_stripe_subscriptions/migration.sql",
    "utf8",
  );
  try {
    await operator.query(`CREATE SCHEMA ${identifier(schema)}`);
    await operator.query(`SET search_path TO ${identifier(schema)}`);
    await operator.query('CREATE TABLE "User" (id UUID PRIMARY KEY)');
    await operator.query(sql);
    const userId = "00000000-0000-4000-8000-000000000001";
    await operator.query('INSERT INTO "User" (id) VALUES ($1)', [userId]);
    await operator.query(
      `INSERT INTO "BillingCustomer" ("userId", "stripeCustomerId", "stripeSubscriptionId", "subscriptionStatus", "currentPeriodEnd")
        VALUES ($1, 'cus_runtime', 'sub_runtime', 'active', '2027-01-01T00:00:00Z')`,
      [userId],
    );
    await operator.query(subscriptions);
    expect((await operator.query('SELECT * FROM "BillingSubscription"')).rows).toEqual([
      {
        stripeSubscriptionId: "sub_runtime",
        userId,
        subscriptionStatus: "active",
        currentPeriodEnd: new Date("2027-01-01T00:00:00Z"),
        givesPro: true,
        deleted: false,
      },
    ]);
    const tables = await operator.query<{ table_name: string; privilege_type: string }>(
      `SELECT table_name, privilege_type FROM information_schema.table_privileges
      WHERE table_schema = $1 AND grantee IN ('devws_app_runtime', 'PUBLIC')
      ORDER BY table_name, privilege_type`,
      [schema],
    );
    expect(tables.rows).toEqual([
      { table_name: "BillingCustomer", privilege_type: "INSERT" },
      { table_name: "BillingCustomer", privilege_type: "SELECT" },
      { table_name: "BillingSubscription", privilege_type: "INSERT" },
      { table_name: "BillingSubscription", privilege_type: "SELECT" },
      { table_name: "ProcessedStripeEvent", privilege_type: "INSERT" },
      { table_name: "ProcessedStripeEvent", privilege_type: "SELECT" },
    ]);
    const updates = await operator.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.column_privileges
      WHERE table_schema = $1 AND grantee IN ('devws_app_runtime', 'PUBLIC') AND privilege_type = 'UPDATE'
      ORDER BY table_name, column_name`,
      [schema],
    );
    expect(updates.rows).toEqual([
      { table_name: "BillingCustomer", column_name: "currentPeriodEnd" },
      { table_name: "BillingCustomer", column_name: "stripeSubscriptionId" },
      { table_name: "BillingCustomer", column_name: "subscriptionStatus" },
      { table_name: "BillingSubscription", column_name: "currentPeriodEnd" },
      { table_name: "BillingSubscription", column_name: "deleted" },
      { table_name: "BillingSubscription", column_name: "givesPro" },
      { table_name: "BillingSubscription", column_name: "subscriptionStatus" },
    ]);
  } finally {
    await operator.query("ROLLBACK; RESET search_path");
    await operator.query(`DROP SCHEMA IF EXISTS ${identifier(schema)} CASCADE`);
  }
});

it("denies schema changes and access to tables outside the app grants", async () => {
  const client = new Client(poolConfig(runtimeUrl));
  try {
    await client.connect();
    for (const statement of [
      'DROP TABLE public."_prisma_migrations"',
      'ALTER TABLE public."Project" ADD COLUMN runtime_test integer',
      'SELECT * FROM public."GitHubWebhookDelivery"',
      'UPDATE public."Verification" SET value = value WHERE false',
      'TRUNCATE public."Verification"',
      'UPDATE public."UserPreferences" SET "userId" = "userId" WHERE false',
      'UPDATE public."Account" SET "providerId" = "providerId" WHERE false',
      'DELETE FROM public."Account" WHERE false',
      `INSERT INTO public."User" ("platformRole") SELECT 'ADMIN'::"PlatformRole" WHERE false`,
      'UPDATE public."User" SET "platformRole" = "platformRole" WHERE false',
      'DELETE FROM public."PlatformAuditEvent" WHERE false',
      'DELETE FROM public."Feedback" WHERE false',
      'UPDATE public."Feedback" SET message = message WHERE false',
      'INSERT INTO public."Feedback" (status) SELECT \'CLOSED\'::"FeedbackStatus" WHERE false',
      'DELETE FROM public."BillingCustomer" WHERE false',
      'UPDATE public."BillingCustomer" SET "userId" = "userId" WHERE false',
      'UPDATE public."BillingCustomer" SET "stripeCustomerId" = "stripeCustomerId" WHERE false',
      'DELETE FROM public."BillingSubscription" WHERE false',
      'TRUNCATE public."BillingSubscription"',
      'UPDATE public."BillingSubscription" SET "userId" = "userId" WHERE false',
      'UPDATE public."BillingSubscription" SET "stripeSubscriptionId" = "stripeSubscriptionId" WHERE false',
      'DELETE FROM public."ProcessedStripeEvent" WHERE false',
      'UPDATE public."ProcessedStripeEvent" SET "eventType" = "eventType" WHERE false',
      'TRUNCATE public."ProcessedStripeEvent"',
    ]) {
      try {
        await expect(client.query(`BEGIN; ${statement}; ROLLBACK;`)).rejects.toMatchObject({
          code: "42501",
        });
      } finally {
        await client.query("ROLLBACK");
      }
    }
  } finally {
    await client.end();
  }
});

it("saves only the signed-in user's checklist preference under runtime grants", async () => {
  const db = runtimeDb!;
  const first = await createSignedInUser(db, "onboarding-first@example.test");
  const second = await createSignedInUser(db, "onboarding-second@example.test");
  const path = "/account/onboarding";
  const request = (body: object, cookie?: string, origin = BASE_URL) =>
    apiRequest(setOnboardingPreference, path, {
      method: "PATCH",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify(body),
      cookie,
    });
  const preferences = (userId: string) =>
    db.userPreferences.findUniqueOrThrow({ where: { userId } });

  expect(await preferences(first.userId)).toMatchObject({ onboardingHidden: false });
  expect((await request({ hidden: true })).status).toBe(401);
  expect((await request({ hidden: true }, first.cookie, "https://other.example.test")).status).toBe(
    403,
  );
  expect((await request({ hidden: true, userId: second.userId }, first.cookie)).status).toBe(400);
  const hidden = await request({ hidden: true }, first.cookie);
  expect(hidden.status).toBe(200);
  expect(await hidden.json()).toMatchObject({ data: { hidden: true } });
  expect(await preferences(first.userId)).toMatchObject({
    onboardingHidden: true,
    timezone: "UTC",
    currency: "EUR",
  });
  expect(await preferences(second.userId)).toMatchObject({ onboardingHidden: false });

  const shown = await request({ hidden: false }, first.cookie);
  expect(await shown.json()).toMatchObject({ data: { hidden: false } });
  expect(await preferences(first.userId)).toMatchObject({ onboardingHidden: false });
  await expect(
    db.$executeRaw`UPDATE "UserPreferences" SET "createdAt" = now() WHERE false`,
  ).rejects.toThrow();
  await expect(db.$executeRaw`DELETE FROM "UserPreferences" WHERE false`).rejects.toThrow();
});

it("updates names with the runtime login but cannot change a workspace slug or type", async () => {
  const db = runtimeDb!;
  const { cookie, userId } = await createSignedInUser(db, "names@example.test");
  const id = await createTeamWorkspace(db, userId);
  const options = {
    method: "PATCH",
    cookie,
    headers: { origin: BASE_URL, "content-type": "application/json" },
    body: JSON.stringify({ name: "New name" }),
  };
  const user = await apiRequest(changeDisplayName, "/me", options);
  expect(await user.json()).toMatchObject({ data: { id: userId, name: "New name" } });
  const team = await apiRequest(renameTeamWorkspace, `/workspaces/${id}`, {
    ...options,
    params: { id },
  });
  expect(await team.json()).toMatchObject({ data: { id, name: "New name" } });
  await expect(db.$executeRaw`UPDATE "Workspace" SET slug = slug WHERE false`).rejects.toThrow();
  await expect(db.$executeRaw`UPDATE "Workspace" SET type = type WHERE false`).rejects.toThrow();
});

it("updates the time zone, currency and appearance with the restricted runtime login", async () => {
  const { cookie } = await createSignedInUser(runtimeDb!, "preferences@example.test");
  const body = { timezone: "Asia/Tokyo", currency: "JPY", appearance: "DARK" };
  const response = await apiRequest(changePreferences, "/me/preferences", {
    method: "PATCH",
    cookie,
    headers: { origin: BASE_URL, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(await response.json()).toEqual({ data: body });
});

it("enforces the production grants for existing runtime and backup roles", async () => {
  const { database } = databaseIdentity(operatorUrl);
  const backup = "devws_prod_backup";
  const { rows } = await operator.query<{ privileges: string }>(`
    SELECT string_agg(privilege_type, ', ') AS privileges FROM pg_database d
    CROSS JOIN LATERAL aclexplode(coalesce(d.datacl, acldefault('d', d.datdba)))
    WHERE datname = current_database() AND grantee = 0
  `);
  const publicDatabaseGrants = rows[0]?.privileges;
  const { rows: schema } = await operator.query<{ usage: boolean }>(
    "SELECT has_schema_privilege('public', 'public', 'USAGE') AS usage",
  );
  expect(
    (await operator.query("SELECT to_regrole('devws_prod_backup') IS NULL AS missing")).rows[0],
  ).toMatchObject({ missing: true });
  const password = randomBytes(32).toString("hex");
  await operator.query(`CREATE ROLE ${backup} LOGIN NOINHERIT PASSWORD '${password}'`);
  try {
    await operator.query(`
      ALTER ROLE ${backup} IN DATABASE ${identifier(database)} SET default_transaction_read_only = on;
      GRANT EXECUTE ON FUNCTION public.merge_outbox_unhealthy(uuid[]) TO devws_app_runtime, ${backup};
      GRANT UPDATE ON public."Project" TO ${backup};
      GRANT USAGE, UPDATE ON SEQUENCE public.runtime_role_test_sequence TO devws_app_runtime, ${backup};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT EXECUTE ON ROUTINES TO devws_app_runtime, ${backup};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT UPDATE ON SEQUENCES TO ${backup};
      ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT INSERT ON TABLES TO ${backup};
      GRANT pg_read_all_data TO ${backup};
    `);
    await expect(grantProductionRoles(operator, database)).rejects.toThrow("Unsafe database role.");
    await operator.query(`REVOKE pg_read_all_data FROM ${backup}`);
    const historySchema = `history_grants_${randomBytes(6).toString("hex")}`;
    const checkHistory = async (schema: string) => {
      for (const table of ["HerdrHistoryDay", "HerdrHistorySession"]) {
        const grants = await operator.query(
          `
          SELECT grantee, privilege_type FROM information_schema.table_privileges
          WHERE table_schema = $1 AND table_name = $2 AND grantee IN ('PUBLIC','devws_app_runtime','devws_prod_backup')
          ORDER BY grantee, privilege_type`,
          [schema, table],
        );
        expect(grants.rows).toEqual([
          { grantee: "devws_app_runtime", privilege_type: "INSERT" },
          { grantee: "devws_app_runtime", privilege_type: "SELECT" },
          { grantee: backup, privilege_type: "SELECT" },
        ]);
      }
    };
    try {
      await operator.query(`CREATE SCHEMA "${historySchema}";
        SET search_path TO "${historySchema}";
        CREATE TABLE "HerdrDevice" ("workspaceId" uuid, id uuid, PRIMARY KEY ("workspaceId", id));
        ALTER DEFAULT PRIVILEGES IN SCHEMA "${historySchema}" GRANT ALL ON TABLES TO PUBLIC, devws_app_runtime, ${backup}`);
      await operator.query(
        await readFile("prisma/migrations/20261227150000_herdr_history/migration.sql", "utf8"),
      );
      await checkHistory(historySchema);
    } finally {
      await operator.query(
        `ROLLBACK; RESET search_path; DROP SCHEMA IF EXISTS "${historySchema}" CASCADE`,
      );
    }
    await operator.query(`GRANT pg_read_all_data TO devws_app_runtime`);
    try {
      await expect(grantProductionRoles(operator, database)).rejects.toThrow(
        "Unsafe database role.",
      );
    } finally {
      await operator.query("REVOKE pg_read_all_data FROM devws_app_runtime");
    }

    // Reset column grants as well as table-level grants.
    await operator.query(`GRANT UPDATE (name) ON public."Project" TO ${backup}`);
    await grantProductionRoles(operator, database);
    await grantProductionRoles(operator, database);

    await checkHistory("public");
    const url = new URL(operatorUrl);
    url.username = backup;
    url.password = password;
    const reader = new Client(poolConfig(url.toString()));
    const app = new Client(poolConfig(runtimeUrl));
    try {
      await reader.connect();
      await app.connect();
      expect((await reader.query("SHOW default_transaction_read_only")).rows).toEqual([
        { default_transaction_read_only: "on" },
      ]);
      await reader.query('SELECT 1 FROM public."_prisma_migrations" LIMIT 1');
      await reader.query('SELECT "finishedPositions" FROM public."HerdrSubmission" LIMIT 0');
      await app.query('SELECT "finishedPositions" FROM public."HerdrSubmission" LIMIT 0');
      await reader.query(
        'SELECT "completedSessionId", "taskId", description FROM public."TimeEntry" LIMIT 0',
      );
      await reader.query(
        'SELECT "taskId", description, revision FROM public."CompletedTimerSession" LIMIT 0',
      );
      await app.query(
        'UPDATE public."CompletedTimerSession" SET "taskId"=NULL,description=NULL,revision=revision WHERE false',
      );
      await app.query('UPDATE public."TimeEntry" SET "taskId"=NULL,description=NULL WHERE false');
      await app.query('SELECT "completedSessionId" FROM public."TimeEntry" LIMIT 0');
      await app.query(
        'UPDATE public."TimeEntry" SET "startsAt"="startsAt","endsAt"="endsAt",billable=false,"updatedAt"=now(), revision=revision WHERE false',
      );
      await reader.query('SELECT * FROM public."HerdrAlert" LIMIT 0');
      await app.query('SELECT * FROM public."HerdrAlert" LIMIT 0');
      await app.query('UPDATE public."HerdrAlert" SET "readAt"=now() WHERE false');
      await app.query(
        'UPDATE public."UserPreferences" SET "notifyAttention"=false,"notifyFinished"=true,"notifyErrors"=false WHERE false',
      );
      await app.query(
        'UPDATE public."UserPreferences" SET timezone=timezone,currency=currency,appearance=appearance WHERE false',
      );
      await reader.query('SELECT automatic FROM public."HerdrAssociation" LIMIT 0');
      await reader.query('SELECT * FROM public."GitHubAttachment" LIMIT 0');
      await reader.query("SELECT last_value FROM public.runtime_role_test_sequence");
      // A user-settable PostgreSQL default cannot confer write privileges.
      await reader.query("SET default_transaction_read_only = off");
      for (const statement of [
        'UPDATE public."CompletedTimerSession" SET "stoppedAt"=now() WHERE false',
        'UPDATE public."TimeEntry" SET "completedSessionId"=NULL WHERE false',
        'INSERT INTO public."TimeEntry" DEFAULT VALUES',
        'UPDATE public."Project" SET name = name WHERE false',
        'DELETE FROM public."Project" WHERE false',
        'UPDATE public."HerdrAlert" SET "readAt"=now() WHERE false',
        'DELETE FROM public."HerdrAssociation" WHERE false',
        'TRUNCATE public."Project"',
        'INSERT INTO public."GitHubAttachment" DEFAULT VALUES',
        'UPDATE public."GitHubAttachment" SET "removedAt" = now() WHERE false',
        'DELETE FROM public."GitHubAttachment" WHERE false',
        "CREATE TEMP TABLE backup_write (id int)",
        "SELECT nextval('public.runtime_role_test_sequence')",
        "SELECT public.merge_outbox_unhealthy(ARRAY[]::uuid[])",
      ]) {
        await expect(reader.query(statement), statement).rejects.toMatchObject({ code: "42501" });
      }
      await app.query('SELECT * FROM public."Verification" LIMIT 0');
      await app.query('SELECT * FROM public."BillingCustomer" LIMIT 0');
      await app.query('SELECT * FROM public."BillingSubscription" LIMIT 0');
      await app.query('SELECT * FROM public."ProcessedStripeEvent" LIMIT 0');
      await app.query('DELETE FROM public."Verification" WHERE false');
      await app.query(
        'UPDATE public."Account" SET password = password, "updatedAt" = "updatedAt" WHERE false',
      );
      for (const statement of [
        'UPDATE public."CompletedTimerSession" SET "stoppedAt"=now() WHERE false',
        'UPDATE public."TimeEntry" SET "completedSessionId"=NULL WHERE false',
        'DELETE FROM public."TimeEntry" WHERE false',
        'INSERT INTO public."HerdrAlert" DEFAULT VALUES',
        'DELETE FROM public."HerdrAlert" WHERE false',
        'UPDATE public."HerdrAlert" SET "resolvedAt"=now() WHERE false',
        'INSERT INTO public."HerdrSubmission" ("finishedPositions") VALUES (ARRAY[1])',
        'UPDATE public."HerdrSubmission" SET "finishedPositions" = ARRAY[1] WHERE false',
        'INSERT INTO public."HerdrAssociation" (automatic) VALUES (true)',
        'UPDATE public."HerdrAssociation" SET automatic = true WHERE false',
        'UPDATE public."Verification" SET value = value WHERE false',
        'DELETE FROM public."ProcessedStripeEvent" WHERE false',
        'UPDATE public."ProcessedStripeEvent" SET "processedAt" = "processedAt" WHERE false',
        "SELECT public.merge_outbox_unhealthy(ARRAY[]::uuid[])",
        "SELECT nextval('public.runtime_role_test_sequence')",
      ]) {
        await expect(app.query(statement), statement).rejects.toMatchObject({ code: "42501" });
      }
    } finally {
      await reader.end();
      await app.end();
    }
  } finally {
    await operator.query(`DROP OWNED BY ${backup}; DROP ROLE ${backup}`);
    if (publicDatabaseGrants) {
      await operator.query(
        `GRANT ${publicDatabaseGrants} ON DATABASE ${identifier(database)} TO PUBLIC`,
      );
    }
    if (schema[0]?.usage) await operator.query("GRANT USAGE ON SCHEMA public TO PUBLIC");
  }
});

it("limits attachment updates to removal and clearing fields on setup and upgrade", async () => {
  const schema = `attachment_grants_${randomBytes(6).toString("hex")}`;
  const sql = await readFile(
    "prisma/migrations/20261222120000_github_attachments/migration.sql",
    "utf8",
  );
  try {
    await operator.query(
      `CREATE SCHEMA ${identifier(schema)}; SET search_path TO ${identifier(schema)}`,
    );
    for (const table of ["Task", "CompletedTimerSession"]) {
      await operator.query(
        `CREATE TABLE ${identifier(table)} ("workspaceId" uuid, "projectId" uuid, id uuid, PRIMARY KEY ("workspaceId","projectId",id))`,
      );
    }
    await operator.query(sql);
    for (const name of ["public", schema]) {
      const result = await operator.query(
        `
        SELECT privilege_type, column_name FROM information_schema.column_privileges
        WHERE table_schema = $1 AND table_name = 'GitHubAttachment'
          AND grantee = 'devws_app_runtime' AND privilege_type = 'UPDATE' ORDER BY column_name
      `,
        [name],
      );
      expect(result.rows.map((row) => row.column_name)).toEqual([
        "accountId",
        "branchName",
        "commitSha",
        "initialTipSha",
        "issueNodeId",
        "issueNumber",
        "removedAt",
        "removedBy",
        "repositoryId",
        "repositoryName",
        "targetKey",
      ]);
      const grants = await operator.query(
        `
        SELECT privilege_type FROM information_schema.table_privileges
        WHERE table_schema = $1 AND table_name = 'GitHubAttachment'
          AND grantee IN ('devws_app_runtime', 'PUBLIC') ORDER BY privilege_type
      `,
        [name],
      );
      expect(grants.rows.map((row) => row.privilege_type)).toEqual(["INSERT", "SELECT"]);
    }
  } finally {
    await operator.query(
      `ROLLBACK; RESET search_path; DROP SCHEMA IF EXISTS ${identifier(schema)} CASCADE`,
    );
  }
});

it("can read, connect, check and disconnect a pilot with the restricted login", async () => {
  const { userId } = await createSignedInUser(runtimeDb!, "runtime-pilot@example.com");
  const { id: workspaceId } = await fixtureDb.workspace.findFirstOrThrow({
    where: { ownerId: userId },
  });
  const { id: projectId } = await fixtureDb.project.create({
    data: { workspaceId, name: "Pilot", creationKey: randomUUID() },
  });
  const { id: sessionId } = await fixtureDb.session.findFirstOrThrow({ where: { userId } });
  const args = [{ authMethod: "session", userId, sessionId }, workspaceId, projectId] as const;
  configureGitHubPilot(workspaceId);
  mockGitHub();
  try {
    const { preview } = await changeGitHubRepository(...args, { action: "preview", revision: 0 });
    await changeGitHubRepository(...args, {
      action: "connect",
      revision: 0,
      confirmation: preview!.confirmation,
    });
    expect(await readGitHubRepository(...args)).toMatchObject({ status: "verified", revision: 1 });
    await changeGitHubRepository(...args, { action: "check", revision: 1 });
    await changeGitHubRepository(...args, { action: "disconnect", revision: 2 });
    expect(await readGitHubRepository(...args)).toMatchObject({
      status: "disconnected",
      revision: 3,
    });
  } finally {
    vi.unstubAllGlobals();
    vi.stubEnv("GITHUB_PILOT_BINDING", "");
    vi.stubEnv("GITHUB_PILOT_PRIVATE_KEY", "");
  }
});

it("can complete a Personal connection with the restricted runtime grants", async () => {
  const { userId } = await createSignedInUser(runtimeDb!, "runtime-flow@example.com");
  const { id: workspaceId } = await fixtureDb.workspace.findFirstOrThrow({
    where: { ownerId: userId },
  });
  const { id: sessionId } = await fixtureDb.session.findFirstOrThrow({ where: { userId } });
  const { id: projectId } = await fixtureDb.project.create({
    data: { workspaceId, name: "Flow", creationKey: randomUUID() },
  });
  const args = [{ authMethod: "session", userId, sessionId }, workspaceId, projectId] as const;
  const { handlers } = fakeApp();
  try {
    const start = await writeFlow(...args, { action: "start" });
    if (!("authorizeUrl" in start)) throw new Error("Missing authorization URL");
    const state = new URL(start.authorizeUrl).searchParams.get("state")!;
    expect((await callback(args[0], { state, code: randomUUID() })).status).toBe(303);
    const flow = await readFlow(...args);
    if (flow.status !== "choose") throw new Error("Missing choice");
    await writeFlow(...args, {
      action: "choose",
      repositoryId: flow.candidates[0]!.repositoryId,
      flowId: flow.flowId,
    });
    const permissions = { metadata: "read", contents: "read" };
    handlers[lookup[0]!] = () => Response.json({ ...installation, permissions });
    handlers[lookup[1]!] = (_, init) =>
      Response.json(
        { ...issued, permissions: JSON.parse(String(init.body)).permissions },
        { status: 201 },
      );
    handlers["/repos/" + repo.full_name + "/branches"] = () => Response.json([{ name: "main" }]);
    await fixtureDb.projectGitHubRepository.updateMany({
      where: { projectId },
      data: { verifiedAt: new Date(0) },
    });
    expect(await readGitHubBranches(...args, { revision: 1, page: 1 })).toMatchObject({
      names: ["main"],
    });
    expect((await readGitHubRepository(...args)).capabilities).toMatchObject({
      branches: "available",
      issues: "permission_missing",
    });
    expect(
      (await changeGitHubRepository(...args, { action: "check", revision: 1 })).state.status,
    ).toBe("verified");
    const slots = runtimeDb!.projectGitHubRepository;
    const readSlot = () =>
      slots.findFirstOrThrow({
        where: { projectId },
        omit: {
          workspaceId: true,
          projectId: true,
          recheckAt: true,
          sharingConfirmedAt: true,
          sharingConfirmedBy: true,
          sharingTextVersion: true,
        },
      });
    const saved = await readSlot();
    const { connectionId, listPermissions, permissionsRevision, ...binding } = saved;
    expect(connectionId).toMatch(/^[a-f0-9-]{36}$/);
    // Reconnect as an older writer, then supply a fresh snapshot at the reused revision.
    handlers["/repos/" + repo.full_name + "/branches"] = async () => {
      await changeGitHubRepository(...args, { action: "disconnect", revision: 2 });
      await slots.updateMany({ where: { projectId }, data: binding });
      await slots.updateMany({
        where: { projectId },
        data: { listPermissions, permissionsRevision },
      });
      return Response.json([{ name: "obsolete" }]);
    };
    await expect(readGitHubBranches(...args, { revision: 2, page: 1 })).rejects.toMatchObject({
      details: [{ code: "github_connection_changed" }],
    });
    const rebound = await readSlot();
    expect(rebound.connectionId).not.toBe(saved.connectionId);
    expect(rebound).toEqual({ ...saved, connectionId: expect.any(String) });
    handlers[lookup[0]!] = () => new Response(null, { status: 429 });
    await expect(readGitHubBranches(...args, { revision: 2, page: 1 })).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    expect(await runtimeDb!.gitHubPause.findUnique({ where: { key: "11|22" } })).toMatchObject({
      count: 1,
    });
  } finally {
    vi.unstubAllGlobals();
    for (const name of ["ID", "CLIENT_ID", "CLIENT_SECRET", "PRIVATE_KEY", "SLUG"])
      vi.stubEnv("GITHUB_APP_" + name, "");
  }
});

it("limits flow updates after setup and an upgrade with default privileges", async () => {
  const schema = identifier(`flow_grants_${randomBytes(6).toString("hex")}`);
  const client = new Client(poolConfig(runtimeUrl));
  try {
    await operator.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema};
      GRANT USAGE ON SCHEMA ${schema} TO devws_app_runtime;
      CREATE TABLE "Project" ("workspaceId" uuid, id uuid, PRIMARY KEY ("workspaceId",id));
      CREATE TABLE "WorkspaceMember" ("workspaceId" uuid, "userId" uuid, PRIMARY KEY ("workspaceId","userId"));
      CREATE TABLE "Session" (id uuid PRIMARY KEY);
      CREATE TABLE "Workspace" (LIKE public."Workspace");
      CREATE TABLE "ProjectGitHubRepository" (LIKE public."ProjectGitHubRepository");
      ALTER TABLE "ProjectGitHubRepository" DROP COLUMN "listPermissions", DROP COLUMN "permissionsRevision", DROP COLUMN "connectionId", DROP COLUMN "recheckAt";
      ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT ALL ON TABLES TO devws_app_runtime;
      ALTER DEFAULT PRIVILEGES IN SCHEMA ${schema} GRANT UPDATE ON TABLES TO PUBLIC;`);
    await operator.query(
      await readFile(
        "prisma/migrations/20261223110000_github_connection_flow/migration.sql",
        "utf8",
      ),
    );
    await operator.query(
      await readFile(
        "prisma/migrations/20261223120000_github_list_permissions/migration.sql",
        "utf8",
      ),
    );
    await operator.query(
      await readFile("prisma/migrations/20261223140000_github_access_events/migration.sql", "utf8"),
    );
    await operator.query(
      await readFile("prisma/migrations/20261223160000_github_team_grants/migration.sql", "utf8"),
    );
    await client.connect();
    for (const name of ["public", schema]) {
      await client.query(
        `UPDATE ${name}."Workspace" SET "updatedAt"=clock_timestamp() WHERE false`,
      );
      await client.query(
        `UPDATE ${name}."ProjectGitHubRepository" SET "sharingConfirmedBy"=null, "sharingTextVersion"=null, "sharingConfirmedAt"=null WHERE false`,
      );
      await client.query(
        `INSERT INTO ${name}."ProjectGitHubRepository" ("sharingConfirmedBy","sharingTextVersion","sharingConfirmedAt") SELECT null::uuid,1,now() WHERE false`,
      );
      await client.query(`SELECT "recheckAt" FROM ${name}."ProjectGitHubRepository" LIMIT 0`);
      await client.query(
        `UPDATE ${name}."ProjectGitHubRepository" SET "listPermissions" = "listPermissions" WHERE false`,
      );
      const { rows } = await client.query(
        `SELECT has_function_privilege(current_user, '${name}.guard_github_list_permissions()', 'EXECUTE') AS allowed`,
      );
      expect(rows[0].allowed).toBe(false);
      for (const sql of [
        `UPDATE ${name}."ProjectGitHubRepository" SET "connectionId"=null WHERE false`,
        `UPDATE ${name}."ProjectGitHubRepository" SET "recheckAt"=null WHERE false`,
        `INSERT INTO ${name}."ProjectGitHubRepository" ("recheckAt") VALUES (now())`,
        `INSERT INTO ${name}."ProjectGitHubRepository" ("connectionId") VALUES (gen_random_uuid())`,
        `UPDATE ${name}."GitHubPause" SET key=key WHERE false`,
        `TRUNCATE ${name}."GitHubPause"`,
      ])
        await expect(client.query(sql)).rejects.toMatchObject({ code: "42501" });
      const table = `${name}."GitHubConnectionFlow"`;
      await client.query(`UPDATE ${table} SET "stateHash"=null, result=null WHERE false`);
      for (const field of [
        "id",
        "workspaceId",
        "projectId",
        "sessionId",
        "userId",
        "appId",
        "revision",
        "expiresAt",
      ]) {
        await expect(
          client.query(`UPDATE ${table} SET "${field}"="${field}" WHERE false`),
        ).rejects.toMatchObject({ code: "42501" });
      }
    }
  } finally {
    await client.end();
    await operator.query(`ROLLBACK; RESET search_path; DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  }
});

it("extends the permission range for present rows, the previous version and the runtime role", async () => {
  const schema = identifier(`ci_permissions_${randomBytes(6).toString("hex")}`);
  const client = new Client(poolConfig(runtimeUrl));
  const read = (name: string) =>
    readFile(`prisma/migrations/${name}/migration.sql`, "utf8").then((sql) => operator.query(sql));
  const table = `${schema}."ProjectGitHubRepository"`;
  // The physical row version and the function identity show a rewrite or a replacement.
  const rows = async () =>
    (await operator.query(`SELECT xmin, ctid, * FROM ${table} ORDER BY "projectId"`)).rows;
  const guard = async () =>
    (
      await operator.query(
        `SELECT oid, proowner, proacl, prosecdef, proconfig, prosrc FROM pg_proc
          WHERE oid = '${schema}.guard_github_list_permissions()'::regprocedure`,
      )
    ).rows[0];
  const save = (mask: number | null) =>
    client.query(`UPDATE ${table} SET "listPermissions"=$1 WHERE revision=1`, [mask]);
  try {
    await operator.query(`CREATE SCHEMA ${schema}; SET search_path TO ${schema};
      GRANT USAGE ON SCHEMA ${schema} TO devws_app_runtime;
      CREATE TABLE "ProjectGitHubRepository" (LIKE public."ProjectGitHubRepository");
      ALTER TABLE "ProjectGitHubRepository" DROP COLUMN "listPermissions", DROP COLUMN "permissionsRevision", DROP COLUMN "connectionId";
      GRANT SELECT, UPDATE ("accessLost") ON "ProjectGitHubRepository" TO devws_app_runtime;`);
    await read("20261223120000_github_list_permissions");
    // Revision 1 is the row that the test changes. The others stay as they are.
    for (const [revision, binding, lost, mask] of [
      [1, "app", false, 7],
      [2, "app", false, 0],
      [3, "app", false, null],
      [4, "app", true, null],
      [5, null, false, null],
    ])
      await operator.query(
        `INSERT INTO "ProjectGitHubRepository" ("workspaceId","projectId",revision,binding,"accessLost","listPermissions","permissionsRevision")
          VALUES (gen_random_uuid(),gen_random_uuid(),$1,$2,$3,$4,$1)`,
        [revision, binding, lost, mask],
      );
    await client.connect();
    await expect(save(8)).rejects.toMatchObject({ code: "23514" });
    await operator.query("GRANT EXECUTE ON FUNCTION guard_github_list_permissions() TO pg_monitor");
    const [before, function_] = [await rows(), await guard()];
    await read("20261224200000_github_ci_permissions");
    expect(await rows()).toEqual(before);
    const { prosrc, ...identity } = await guard();
    expect({ ...identity, prosrc: prosrc.replace("0 AND 31", "0 AND 7") }).toEqual(function_);
    expect(prosrc).not.toBe(function_.prosrc);
    expect(identity).toMatchObject({
      prosecdef: false,
      proconfig: ["search_path=pg_catalog, pg_temp"],
    });
    // The previous version writes 0 to 7. The new one writes up to 31.
    for (const mask of [0, 7, 8, 16, 31, null]) {
      await save(mask);
      expect((await client.query(`SELECT * FROM ${table} WHERE revision=1`)).rows).toMatchObject([
        { listPermissions: mask },
      ]);
    }
    await save(31);
    for (const mask of [-1, 32]) await expect(save(mask)).rejects.toMatchObject({ code: "23514" });
    await expect(
      client.query(`UPDATE ${table} SET "permissionsRevision"=0 WHERE revision=1`),
    ).rejects.toMatchObject({ code: "23514" });
    await client.query(`UPDATE ${table} SET "accessLost"=true WHERE revision=1`);
    expect((await client.query(`SELECT * FROM ${table} WHERE revision=1`)).rows).toMatchObject([
      { listPermissions: null, permissionsRevision: null, connectionId: expect.any(String) },
    ]);
    await expect(
      client.query(`SELECT ${schema}.guard_github_list_permissions()`),
    ).rejects.toMatchObject({ code: "42501" });
  } finally {
    await client.end();
    await operator.query(`ROLLBACK; RESET search_path; DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  }
});

it("adds only the due date update grant to the existing invoice grants", async () => {
  const schema = `invoice_grant_${randomBytes(6).toString("hex")}`;
  const sql = await readFile(
    "prisma/migrations/20261228170000_invoice_due_date/migration.sql",
    "utf8",
  );
  try {
    await operator.query(`
      CREATE SCHEMA ${identifier(schema)};
      SET search_path TO ${identifier(schema)};
      CREATE TABLE "Invoice" (id uuid, "number" bigint, "finalizedAt" timestamptz, total numeric);
      GRANT UPDATE ("number", "finalizedAt") ON "Invoice" TO devws_app_runtime;
    `);
    await operator.query(sql);
    const { rows } = await operator.query(
      `
      SELECT column_name FROM information_schema.column_privileges
      WHERE table_schema = $1 AND table_name = 'Invoice' AND grantee = 'devws_app_runtime'
      AND privilege_type = 'UPDATE' ORDER BY column_name
    `,
      [schema],
    );
    expect(rows).toEqual(
      ["dueDate", "finalizedAt", "number"].map((column_name) => ({ column_name })),
    );
  } finally {
    await operator.query("ROLLBACK; RESET search_path");
    await operator.query(`DROP SCHEMA IF EXISTS ${identifier(schema)} CASCADE`);
  }
});

it("adds only the line text update grant on upgrade", async () => {
  const schema = `line_grant_${randomBytes(6).toString("hex")}`;
  const sql = await readFile(
    "prisma/migrations/20261228182000_invoice_line_text/migration.sql",
    "utf8",
  );
  try {
    await operator.query(`
      CREATE SCHEMA ${identifier(schema)};
      SET search_path TO ${identifier(schema)};
      CREATE TYPE "ProjectCurrency" AS ENUM ('EUR');
      CREATE TABLE "InvoiceLine" ("invoiceId" uuid, amount numeric);
    `);
    await operator.query(sql);
    const { rows } = await operator.query(
      `
      SELECT column_name FROM information_schema.column_privileges
      WHERE table_schema = $1 AND table_name = 'InvoiceLine' AND grantee = 'devws_app_runtime'
      AND privilege_type = 'UPDATE'
    `,
      [schema],
    );
    expect(rows).toEqual([{ column_name: "text" }]);
  } finally {
    await operator.query("ROLLBACK; RESET search_path");
    await operator.query(`DROP SCHEMA IF EXISTS ${identifier(schema)} CASCADE`);
  }
});

it("starts last active off on upgrade and limits runtime grants on both new columns", async () => {
  const schema = `last_active_${randomBytes(6).toString("hex")}`;
  try {
    await operator.query(`
      CREATE SCHEMA ${identifier(schema)};
      SET search_path TO ${identifier(schema)};
      CREATE TABLE "WorkspaceMember" AS
        SELECT "workspaceId", "userId", role, "shareWorkStatus", "shareWorkProject",
               "shareOnlinePresence", "onlineUntil", "membershipVersion", "createdAt", "updatedAt"
        FROM public."WorkspaceMember" WITH NO DATA;
      GRANT SELECT, INSERT, UPDATE, DELETE ON "WorkspaceMember" TO devws_app_runtime;
      INSERT INTO "WorkspaceMember" ("shareOnlinePresence", "onlineUntil") VALUES (true, now());
    `);
    for (const migration of [
      "20261228190000_team_last_active",
      "20261228191000_validate_team_last_active",
    ]) {
      await operator.query(await readFile(`prisma/migrations/${migration}/migration.sql`, "utf8"));
    }
    expect(
      (await operator.query('SELECT "shareLastActive", "lastActiveHour" FROM "WorkspaceMember"'))
        .rows,
    ).toEqual([{ shareLastActive: false, lastActiveHour: null }]);
    expect(
      (
        await operator.query(`
      SELECT convalidated FROM pg_constraint WHERE conrelid = '"WorkspaceMember"'::regclass
    `)
      ).rows,
    ).toEqual([{ convalidated: true }, { convalidated: true }]);
    for (const name of [schema, "public"]) {
      const { rows } = await operator.query(
        `
        SELECT column_name, privilege_type FROM information_schema.column_privileges
        WHERE table_schema = $1 AND table_name = 'WorkspaceMember' AND grantee = 'devws_app_runtime'
          AND column_name IN ('shareLastActive', 'lastActiveHour') ORDER BY 1, 2
      `,
        [name],
      );
      expect(rows).toEqual(
        ["lastActiveHour", "shareLastActive"].flatMap((column_name) =>
          ["SELECT", "UPDATE"].map((privilege_type) => ({ column_name, privilege_type })),
        ),
      );
    }
  } finally {
    await operator.query("ROLLBACK; RESET search_path");
    await operator.query(`DROP SCHEMA IF EXISTS ${identifier(schema)} CASCADE`);
  }
});
