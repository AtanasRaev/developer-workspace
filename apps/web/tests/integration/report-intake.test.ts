import { createHmac, randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/v1/reports/route";
import { POST as POST_STATUS } from "@/app/api/v1/reports/status/route";
import { getDb, poolConfig } from "@/lib/db";
import {
  processMergeOutboxBatch,
  requeueMergeOutboxEvent,
} from "@/modules/github-repositories/merge-outbox";
import { updateTask } from "@/modules/tasks";
import { assertConnectedToTestDatabase } from "../../prisma/db-target-guard";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();
const worker = new Client(poolConfig(process.env.TEST_DATABASE_URL!));
const secret = "42".repeat(32);
const original = {
  externalId: "example:42",
  title: "Test report",
  description: "Test description",
};
let target: { workspaceId: string; projectId: string };
let ownerId: string;

async function createProject() {
  const key = randomUUID();
  const user = await db.user.create({ data: { name: "Report test", email: `${key}@example.com` } });
  const workspace = await db.workspace.create({
    data: {
      name: "Report test",
      slug: key,
      type: "PERSONAL",
      ownerId: user.id,
      members: { create: { userId: user.id, role: "OWNER" } },
    },
  });
  const project = await db.project.create({
    data: { name: "Report test", workspaceId: workspace.id, creationKey: key },
  });
  return { workspaceId: workspace.id, projectId: project.id, ownerId: user.id };
}

function request(
  body = JSON.stringify(original),
  {
    binding = target,
    signature,
    headers,
    url = "http://localhost/api/v1/reports",
    purpose = "report.v1",
  }: {
    binding?: typeof target;
    signature?: string;
    headers?: Record<string, string>;
    url?: string;
    purpose?: string;
  } = {},
) {
  const digest = createHmac("sha256", Buffer.from(secret, "hex"))
    .update(`${purpose}\n${binding.workspaceId}\n${binding.projectId}\n`)
    .update(body)
    .digest("hex");
  return new Request(url, {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      "x-report-signature-256": signature ?? `sha256=${digest}`,
      ...headers,
    },
  });
}

function statusRequest(
  fields: Record<string, unknown> = {},
  options: NonNullable<Parameters<typeof request>[1]> = {},
) {
  return request(
    JSON.stringify({
      externalId: original.externalId,
      sentAt: Math.floor(Date.now() / 1000),
      ...fields,
    }),
    {
      purpose: `report.status.v1\n${ownerId}`,
      url: "http://localhost/api/v1/reports/status",
      ...options,
    },
  );
}

async function setArchive(archivedAt: Date | null) {
  await db.project.update({ where: { id: target.projectId }, data: { archivedAt } });
}

async function makeDue(id: string) {
  await db.$executeRaw`UPDATE "OutboxEvent" SET "availableAt" = now() - interval '1 minute' WHERE "id" = ${id}::uuid`;
}

beforeAll(async () => {
  await worker.connect();
  assertConnectedToTestDatabase(
    (await worker.query("SELECT current_database() AS name")).rows[0].name,
  );
});

beforeEach(async () => {
  await resetTestDatabase(db);
  const project = await createProject();
  ownerId = project.ownerId;
  target = { workspaceId: project.workspaceId, projectId: project.projectId };
  vi.stubEnv("REPORT_INTAKE_WORKSPACE_ID", target.workspaceId);
  vi.stubEnv("REPORT_INTAKE_PROJECT_ID", target.projectId);
  vi.stubEnv("REPORT_INTAKE_SECRET", secret);
});

afterEach(() => vi.unstubAllEnvs());
afterAll(async () => {
  try {
    await resetTestDatabase(db);
  } finally {
    await worker.end();
    await db.$disconnect();
  }
});

it("keeps status sync opt-in and separates signed status requests from report intake", async () => {
  vi.stubEnv("REPORT_STATUS_SYNC_OWNER_ID", undefined);
  expect((await POST_STATUS(statusRequest())).status).toBe(404);
  vi.stubEnv("REPORT_STATUS_SYNC_OWNER_ID", ownerId);
  const missing = statusRequest();
  missing.headers.delete("x-report-signature-256");
  expect((await POST_STATUS(missing)).status).toBe(401);
  expect((await POST_STATUS(statusRequest({}, { purpose: "report.v1" }))).status).toBe(401);
  expect((await POST(statusRequest())).status).toBe(401);
  const headers = { cookie: "synthetic=session" };
  expect((await POST(request(undefined, { headers }))).status).toBe(401);
  expect((await POST_STATUS(statusRequest({}, { headers }))).status).toBe(401);
  expect(
    (await POST_STATUS(statusRequest({}, { purpose: `report.status.v1\n${randomUUID()}` }))).status,
  ).toBe(401);
  expect(
    (await POST_STATUS(statusRequest({ sentAt: Math.floor(Date.now() / 1000) - 600 }))).status,
  ).toBe(401);
  expect((await POST_STATUS(statusRequest({ workspaceId: target.workspaceId }))).status).toBe(400);
  expect((await POST_STATUS(statusRequest({ externalId: "x".repeat(1024) }))).status).toBe(413);
  expect(await db.externalReport.count()).toBe(0);
});

it("returns only the current source status, handles replays, and leaves conflicting data intact", async () => {
  vi.stubEnv("REPORT_STATUS_SYNC_OWNER_ID", ownerId);
  expect((await POST_STATUS(statusRequest())).status).toBe(404);
  expect((await POST(request())).status).toBe(202);
  expect(await (await POST_STATUS(statusRequest())).json()).toEqual({
    data: { outcome: "waiting", processingStatus: "Pending" },
  });
  expect((await processMergeOutboxBatch(worker)).delivered).toBe(1);
  const task = await db.task.findFirstOrThrow();
  const initial = await POST_STATUS(statusRequest());
  expect(initial.headers.get("cache-control")).toBe("no-store");
  expect(await initial.json()).toEqual({
    data: { outcome: "update", status: "TODO", revision: 0 },
  });

  const principal = { authMethod: "session", userId: ownerId, sessionId: randomUUID() } as const;
  for (const [revision, status] of [
    [0, "IN_PROGRESS"],
    [1, "DONE"],
  ] as const) {
    await updateTask(principal, target.workspaceId, target.projectId, task.id, {
      revision,
      status,
    });
  }
  const poll = statusRequest({ known: { status: "TODO", revision: 0 } });
  const replay = poll.clone();
  const latest = { status: "DONE", revision: 2 };
  for (const delivery of [poll, replay]) {
    expect(await (await POST_STATUS(delivery)).json()).toEqual({
      data: { outcome: "update", ...latest },
    });
  }
  expect(await (await POST_STATUS(statusRequest({ known: latest }))).json()).toEqual({
    data: { outcome: "current", ...latest },
  });
  expect((await POST_STATUS(statusRequest({ known: { ...latest, status: "TODO" } }))).status).toBe(
    409,
  );
  expect((await POST_STATUS(statusRequest({ known: { ...latest, revision: 3 } }))).status).toBe(
    409,
  );
  expect(await db.task.findMany()).toMatchObject([{ id: task.id, ...latest }]);
  expect(await db.externalReport.count()).toBe(1);
  expect(await db.outboxEvent.count()).toBe(1);
  expect(await db.outboxConsumerCompletion.count()).toBe(1);
});

it("checks the bound project and removes status access when the owner membership ends", async () => {
  vi.stubEnv("REPORT_STATUS_SYNC_OWNER_ID", ownerId);
  expect((await POST(request())).status).toBe(202);
  expect((await processMergeOutboxBatch(worker)).delivered).toBe(1);
  const sibling = await db.project.create({
    data: {
      workspaceId: target.workspaceId,
      name: "Sibling project",
      creationKey: randomUUID(),
    },
  });
  const otherBinding = { workspaceId: target.workspaceId, projectId: sibling.id };
  expect((await POST_STATUS(statusRequest({}, { binding: otherBinding }))).status).toBe(401);
  vi.stubEnv("REPORT_INTAKE_PROJECT_ID", sibling.id);
  expect((await POST_STATUS(statusRequest({}, { binding: otherBinding }))).status).toBe(404);
  vi.stubEnv("REPORT_INTAKE_PROJECT_ID", target.projectId);
  await db.workspaceMember.delete({
    where: { workspaceId_userId: { workspaceId: target.workspaceId, userId: ownerId } },
  });
  expect((await POST_STATUS(statusRequest())).status).toBe(404);
});

it("rejects invalid signatures, a different signed binding, and missing configuration", async () => {
  const missing = request();
  missing.headers.delete("x-report-signature-256");
  expect((await POST(missing)).status).toBe(401);
  expect((await POST(request(undefined, { signature: "invalid" }))).status).toBe(401);
  expect((await POST(request(undefined, { signature: `sha256=${"00".repeat(32)}` }))).status).toBe(
    401,
  );
  const different = await createProject();
  expect((await POST(request(undefined, { binding: different }))).status).toBe(401);
  const signed = request();
  const changed = request(JSON.stringify({ ...original, title: "Changed after signing" }), {
    signature: signed.headers.get("x-report-signature-256")!,
  });
  expect((await POST(changed)).status).toBe(401);
  vi.stubEnv("REPORT_INTAKE_SECRET", undefined);
  expect((await POST(request())).status).toBe(404);
  expect(await db.outboxEvent.count()).toBe(0);
});

it("enforces the body and field limits and rejects caller-supplied scope", async () => {
  expect((await POST(request(undefined, { headers: { "content-length": "65537" } }))).status).toBe(
    413,
  );
  expect((await POST(request(" ".repeat(65_537)))).status).toBe(413);
  expect((await POST(request(undefined, { headers: { "content-encoding": "gzip" } }))).status).toBe(
    400,
  );
  expect(
    (await POST(request(undefined, { url: "http://localhost/api/v1/reports?externalId=123" })))
      .status,
  ).toBe(400);
  for (const fields of [
    { title: "a".repeat(201) },
    { description: "a".repeat(4001) },
    { externalId: "a".repeat(129) },
    { projectId: randomUUID() },
    { workspaceId: randomUUID() },
  ]) {
    const response = await POST(request(JSON.stringify({ ...original, ...fields })));
    expect(response.status).toBe(400);
    expect(await response.text()).not.toContain(original.externalId);
  }
  expect(await db.outboxEvent.count()).toBe(0);
  const body = JSON.stringify({
    ...original,
    title: "a".repeat(200),
    externalId: "a".repeat(128),
    description: "a".repeat(4000),
  });
  expect((await POST(request(body.padEnd(65_536)))).status).toBe(202);
});

it("saves one normalized report and event for concurrent duplicates and rejects changed content", async () => {
  const requests = [
    request(),
    request(
      JSON.stringify({
        ...original,
        title: ` ${original.title} `,
        description: ` ${original.description} `,
      }),
    ),
  ];
  const responses = await Promise.all(requests.map((delivery) => POST(delivery)));
  expect(responses.map(({ status }) => status).sort()).toEqual([200, 202]);
  const duplicate = responses.find(({ status }) => status === 200)!;
  expect(await duplicate.json()).toEqual({ data: { outcome: "duplicate" } });
  const saved = await db.externalReport.findMany();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({ ...target, ...original });
  const events = await db.outboxEvent.findMany();
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({
    type: "report.received",
    version: 1,
    workspaceId: target.workspaceId,
    reportId: saved[0]!.id,
  });
  expect(await db.task.count()).toBe(0);
  const conflict = await POST(
    request(JSON.stringify({ ...original, description: "Different description" })),
  );
  expect(conflict.status).toBe(409);
  expect(await db.externalReport.count()).toBe(1);
  expect(await db.outboxEvent.count()).toBe(1);
});

it("checks that the configured project belongs to the configured workspace and is active", async () => {
  const other = await createProject();
  vi.stubEnv("REPORT_INTAKE_PROJECT_ID", other.projectId);
  expect(
    (await POST(request(undefined, { binding: { ...target, projectId: other.projectId } }))).status,
  ).toBe(404);
  vi.stubEnv("REPORT_INTAKE_PROJECT_ID", target.projectId);
  await setArchive(new Date());
  expect((await POST(request())).status).toBe(409);
  expect(await db.externalReport.count()).toBe(0);
  expect(await db.outboxEvent.count()).toBe(0);
  await setArchive(null);
  expect((await POST(request())).status).toBe(202);
  await setArchive(new Date());
  expect((await POST(request())).status).toBe(200);
});

it("rolls back the report when enqueue fails and accepts a retry", async () => {
  await db.$executeRaw`ALTER TABLE "OutboxEvent" ADD CONSTRAINT "test_report_enqueue_failure" CHECK ("type" <> 'report.received')`;
  try {
    expect((await POST(request())).status).toBe(500);
    expect(await db.externalReport.count()).toBe(0);
    expect(await db.outboxEvent.count()).toBe(0);
  } finally {
    await db.$executeRaw`ALTER TABLE "OutboxEvent" DROP CONSTRAINT "test_report_enqueue_failure"`;
  }
  expect((await POST(request())).status).toBe(202);
});

it("rolls back the task, report link and notification, then delivers them once across replay", async () => {
  expect((await POST(request())).status).toBe(202);
  const event = await db.outboxEvent.findFirstOrThrow();
  await setArchive(new Date());
  expect(await processMergeOutboxBatch(worker)).toEqual({
    selected: 1,
    delivered: 0,
    unhealthy: false,
  });
  expect(await db.task.count()).toBe(0);
  expect(await db.reportNotification.count()).toBe(0);
  await setArchive(null);
  await makeDue(event.id);
  await db.$executeRaw`ALTER TABLE "OutboxEvent" ADD CONSTRAINT "test_report_delivery_failure" CHECK ("deliveredAt" IS NULL)`;
  try {
    expect(await processMergeOutboxBatch(worker)).toEqual({
      selected: 1,
      delivered: 0,
      unhealthy: false,
    });
    expect(await db.task.count()).toBe(0);
    expect(await db.outboxConsumerCompletion.count()).toBe(0);
    expect(await db.reportNotification.count()).toBe(0);
    expect(await db.outboxEvent.findFirstOrThrow()).toMatchObject({
      attempts: 2,
      failureCode: "processing_failed",
      claimToken: null,
    });
  } finally {
    await db.$executeRaw`ALTER TABLE "OutboxEvent" DROP CONSTRAINT "test_report_delivery_failure"`;
  }
  await makeDue(event.id);
  expect(await processMergeOutboxBatch(worker)).toEqual({
    selected: 1,
    delivered: 1,
    unhealthy: false,
  });
  const task = await db.task.findFirstOrThrow();
  expect(task.id).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-7/);
  expect(task).toMatchObject({
    ...target,
    title: original.title,
    description: original.description,
    type: "BUG",
    priority: "NORMAL",
    status: "TODO",
    revision: 0,
  });
  expect(await db.outboxConsumerCompletion.count()).toBe(1);
  const notification = await db.reportNotification.findFirstOrThrow();
  expect(notification).toEqual({
    workspaceId: target.workspaceId,
    reportId: event.reportId,
    type: "report_task_created",
    recipientUserId: ownerId,
  });
  await expect(db.reportNotification.create({ data: notification })).rejects.toMatchObject({
    code: "P2002",
  });
  expect((await POST(request())).status).toBe(200);
  expect(await processMergeOutboxBatch(worker)).toEqual({
    selected: 0,
    delivered: 0,
    unhealthy: false,
  });

  await db.task.update({ where: { id: task.id }, data: { title: "Title edited after delivery" } });
  await db.outboxEvent.update({
    where: { id: event.id },
    data: { deliveredAt: null, terminalAt: new Date(), failureCode: "processing_failed" },
  });
  expect(await requeueMergeOutboxEvent(worker, event.id, "Synthetic replay")).toBe(true);
  expect(await processMergeOutboxBatch(worker)).toEqual({
    selected: 1,
    delivered: 1,
    unhealthy: false,
  });
  expect(await db.task.findMany()).toMatchObject([
    { id: task.id, title: "Title edited after delivery" },
  ]);
  expect(await db.outboxConsumerCompletion.count()).toBe(1);
  expect(await db.reportNotification.findMany()).toEqual([notification]);
});
