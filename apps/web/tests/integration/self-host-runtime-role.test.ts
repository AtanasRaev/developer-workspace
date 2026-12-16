import { randomBytes, randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { POST as createClient } from "@/app/api/v1/workspaces/[id]/clients/route";
import { PATCH as finalizeInvoice } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/route";
import { POST as recordPayment } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/[invoiceId]/payments/route";
import { POST as createInvoice } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/route";
import { PATCH as updateProject } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/route";
import { POST as createTask } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/route";
import { POST as createEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { POST as createProject } from "@/app/api/v1/workspaces/[id]/projects/route";
import { PATCH as updateTimer } from "@/app/api/v1/workspaces/[id]/timer/route";
import { PrismaClient } from "@/generated/prisma/client";
import { getDb, poolConfig } from "@/lib/db";
import { assertConnectedToTestDatabase, databaseIdentity } from "../../prisma/db-target-guard";
import { provisionSelfHostRuntime } from "../../scripts/self-host-runtime-role";
import { apiRequest } from "../setup/api-request";
import { authRequest, BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const operatorUrl = process.env.TEST_DATABASE_URL!;
const operator = new Client(poolConfig(operatorUrl));
let fixtureDb: PrismaClient;
let runtimeDb: PrismaClient | undefined;
let runtimeUrl: string;
let createdRole = false;

beforeAll(async () => {
  const identity = databaseIdentity(operatorUrl);
  if (!["127.0.0.1", "::1", "localhost"].includes(identity.host)) {
    throw new Error("Runtime role tests require an isolated loopback test database.");
  }
  await operator.connect();
  const { rows } = await operator.query<{ name: string; missing: boolean }>(
    "SELECT current_database() AS name, to_regrole('devws_app_runtime') IS NULL AS missing",
  );
  assertConnectedToTestDatabase(rows[0]!.name);
  const oldPassword = randomBytes(32).toString("hex");
  await provisionSelfHostRuntime(operator, identity.database, oldPassword);
  createdRole = rows[0]!.missing;

  const url = new URL(operatorUrl);
  url.username = "devws_app_runtime";
  url.password = oldPassword;
  const oldLogin = new Client(poolConfig(url.toString()));
  await oldLogin.connect();
  await oldLogin.end();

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
    if (createdRole)
      await operator.query("DROP OWNED BY devws_app_runtime; DROP ROLE devws_app_runtime");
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

  const client = await write(createClient, "/clients", { name: "Synthetic client" }, 201);
  const project = await write(
    createProject,
    "/projects",
    { name: "Synthetic project", creationKey: randomUUID() },
    201,
  );
  const projectId = project.id as string;
  const scope = { projectId };
  const path = `/projects/${projectId}`;
  await write(
    updateProject,
    path,
    { revision: project.revision, clientId: client.id },
    200,
    scope,
    "PATCH",
  );
  await write(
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
      revision: 0,
      projectId,
      requestKey: randomUUID(),
    },
    200,
    {},
    "PATCH",
  );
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
    finalizeInvoice,
    invoicePath,
    { action: "finalize" },
    200,
    { projectId, invoiceId },
    "PATCH",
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

  expect((await authRequest("/sign-out", { cookie, origin: BASE_URL })).status).toBe(200);
});

it("denies schema changes and access to tables outside the app grants", async () => {
  const client = new Client(poolConfig(runtimeUrl));
  try {
    await client.connect();
    for (const statement of [
      'DROP TABLE public."_prisma_migrations"',
      'ALTER TABLE public."Project" ADD COLUMN runtime_test integer',
      'SELECT * FROM public."GitHubWebhookDelivery"',
      'SELECT * FROM public."Verification"',
      "UPDATE public.\"UserPreferences\" SET timezone = 'UTC' WHERE false",
      'DELETE FROM public."Account" WHERE false',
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
