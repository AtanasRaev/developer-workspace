import { herdrBaseline, herdrObservation } from "../fixtures/herdr-monitoring";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ERROR_MESSAGES, ERROR_STATUS, type ErrorCode } from "@devws/contracts";
import { expect, vi } from "vitest";
import { POST as createInvoice } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/invoices/route";
import { POST as createTimeEntry } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/time-entries/route";
import { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { uuidv7 } from "@/lib/uuidv7";
import * as verificationMail from "@/modules/identity/verification-mail";
import { apiRequest as callApi, type ApiRequestOptions } from "./api-request";
import { publishedOperations } from "./authorization-matrix";
import { BASE_URL } from "./auth-request";
import type { TestUser } from "./users";

const db = getDb();
const operations = publishedOperations();
const root = fileURLToPath(new URL("../../src/app/api/v1/", import.meta.url));
export const fixtureId = "00000000-0000-4000-8000-000000000001";

// Snapshot each business table, including audit and outbox records. Authentication sessions
// and rate-limit counters can change during a denied request. Digests keep row contents out of
// assertion output and include every column, even columns that the API does not return.
const businessTables = Object.values(Prisma.ModelName).filter(
  (name) => !["Session", "Account", "Verification", "RateLimit"].includes(name),
);

export async function snapshotBusinessRecords() {
  const records = await db.$queryRaw<{ table: string; count: bigint; digest: string }[]>(
    Prisma.join(
      businessTables.map(
        (table) => Prisma.sql`
      SELECT ${table}::text AS "table", count(*) AS "count",
        md5(coalesce(string_agg(to_jsonb(row)::text, '' ORDER BY to_jsonb(row)::text), '')) AS digest
      FROM ${Prisma.raw(`"${table}"`)} AS row
    `,
      ),
      " UNION ALL ",
    ),
  );
  return records.sort((a, b) => a.table.localeCompare(b.table));
}

export async function apiRequest(
  handler: Parameters<typeof callApi>[0],
  path: string,
  options: ApiRequestOptions = {},
  checkDeniedWrite = true,
) {
  const requestId = options.headers?.["x-request-id"] ?? randomUUID();
  const write = checkDeniedWrite && options.method !== undefined && options.method !== "GET";
  const before = write ? await snapshotBusinessRecords() : undefined;
  const response = await callApi(handler, path, {
    ...options,
    headers: { ...options.headers, "x-request-id": requestId },
  });
  expect(response.headers.get("x-request-id")).toBe(requestId);
  if (write && response.status >= 400) {
    expect(await snapshotBusinessRecords(), `Denied write: ${options.method} ${path}`).toEqual(
      before,
    );
  }
  return response;
}

export interface WorkspaceFixture {
  id: string;
  projectId: string;
  projectName: string;
  taskId: string;
  clientId: string;
  entryId: string;
  invoiceId: string;
}

export const writeHeaders = { origin: BASE_URL, "content-type": "application/json" };
export const date = "2026-01-02";

export async function createWorkspaceFixture(
  id: string,
  owner: TestUser,
  projectName: string,
  entryDate = date,
) {
  const client = await db.client.create({
    data: { workspaceId: id, name: `${projectName} client` },
  });
  const project = await db.project.create({
    data: {
      workspaceId: id,
      name: projectName,
      creationKey: uuidv7(),
      clientId: client.id,
      revision: 1,
    },
  });
  await db.projectRate.create({
    data: {
      workspaceId: id,
      projectId: project.id,
      revision: 1,
      amount: "60",
      currency: "EUR",
      effectiveAt: new Date("2026-01-01T00:00:00Z"),
    },
  });
  const task = await db.task.create({
    data: {
      workspaceId: id,
      projectId: project.id,
      creationKey: uuidv7(),
      title: `${projectName} task`,
      type: "FEATURE",
    },
  });
  const path = `/workspaces/${id}/projects/${project.id}`;
  const options = {
    cookie: owner.cookie,
    params: { id, projectId: project.id },
    method: "POST",
    headers: writeHeaders,
  };
  const entry = await apiRequest(
    createTimeEntry,
    `${path}/time-entries`,
    {
      ...options,
      body: JSON.stringify({
        creationKey: uuidv7(),
        startsAt: `${entryDate}T09:00:00Z`,
        endsAt: `${entryDate}T10:00:00Z`,
        billable: true,
      }),
    },
    false,
  );
  expect(entry.status).toBe(201);
  const entryId = (await entry.json()).data.id as string;
  const invoice = await apiRequest(
    createInvoice,
    `${path}/invoices`,
    {
      ...options,
      body: JSON.stringify({ clientId: client.id, entryIds: [entryId] }),
    },
    false,
  );
  expect(invoice.status).toBe(201);
  const invoiceId = (await invoice.json()).data.id as string;
  return {
    id,
    projectId: project.id,
    projectName,
    taskId: task.id,
    clientId: client.id,
    entryId,
    invoiceId,
  };
}

// Call the repository's route handler in-process. The request has no real network destination.
// Use a fixed ID when a case does not need a saved record.
export async function request(
  operation: (typeof operations)[number],
  options: Omit<ApiRequestOptions, "method"> & { query?: string } = {},
  checkDeniedWrite = true,
) {
  const { query = "", ...requestOptions } = options;
  const relativePath = operation.path.slice("/api/v1".length);
  const directory = relativePath.slice(1).replace(/\{([^}]+)\}/g, "[$1]");
  const route: Record<string, Parameters<typeof apiRequest>[0]> = await import(
    join(root, directory, "route.ts")
  );
  const params: Record<string, string> = {};
  const path = relativePath.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const id = options.params?.[name] ?? fixtureId;
    params[name] = id;
    return id;
  });
  return apiRequest(
    route[operation.method]!,
    `${path}${query}`,
    {
      ...requestOptions,
      method: operation.method,
      params,
    },
    checkDeniedWrite,
  );
}

export function operationRequest(
  operationId: string,
  options: Parameters<typeof request>[1] = {},
  checkDeniedWrite = true,
) {
  const operation = operations.find((item) => item.operationId === operationId);
  expect(operation, operationId).toBeDefined();
  return request(operation!, options, checkDeniedWrite);
}

export async function enrollDevice(id: string, owner: TestUser) {
  const response = await operationRequest(
    "enrollHerdrDevice",
    {
      cookie: owner.cookie,
      params: { id },
      headers: writeHeaders,
      body: JSON.stringify({ enroll: true }),
    },
    false,
  );
  expect(response.status).toBe(201);
  return (await response.json()).data as { id: string; credential: string };
}

export function submitBaseline(
  credential: string,
  streamId = randomUUID(),
  agentSessionId?: string,
  durable = false,
) {
  const sentAt = new Date().toISOString();
  return operationRequest("receiveHerdrSubmission", {
    headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
    body: JSON.stringify({
      version: 1,
      submissionId: randomUUID(),
      streamId,
      sequence: 0,
      kind: "baseline",
      sentAt,
      gapBeforeBaseline: false,
      durableSessions: durable ? true : undefined,
      observations: agentSessionId
        ? [
            {
              provider: "herdr",
              slotId: durable ? "b".repeat(64) : undefined,
              agentSessionId,
              observationId: randomUUID(),
              observedAt: sentAt,
              agentType: "codex",
              status: "working",
              order: 1,
            },
          ]
        : [],
    }),
  });
}

export async function profileFixture(id: string, owner: TestUser) {
  const device = await enrollDevice(id, owner);
  const firstStreamId = randomUUID();
  const agentSessionId = randomUUID();
  expect(
    (await submitBaseline(device.credential, firstStreamId, agentSessionId, true)).status,
  ).toBe(204);
  const { id: profileId } = await db.herdrAgentProfile.create({
    data: { workspaceId: id, userId: owner.userId, name: randomUUID(), role: "REVIEWER" },
  });
  return {
    action: "assign",
    deviceId: device.id,
    firstStreamId,
    agentSessionId,
    assignmentRevision: 0,
    profileId,
  };
}

export async function expectDenied(response: Response, code: ErrorCode) {
  expect(response.status).toBe(ERROR_STATUS[code]);
  expect(await response.json()).toEqual({
    error: {
      code,
      message: ERROR_MESSAGES[code],
      requestId: response.headers.get("x-request-id"),
    },
  });
  expect(response.headers.get("cache-control")).toBe("no-store");
}

export async function expectEquivalentDenials(
  foreign: Response,
  absent: Response,
  code: ErrorCode,
) {
  await expectDenied(foreign.clone(), code);
  await expectDenied(absent.clone(), code);
  expect(await foreign.json()).toEqual(await absent.json());
  for (const header of ["cache-control", "content-type", "x-request-id"]) {
    expect(foreign.headers.get(header)).toBe(absent.headers.get(header));
  }
}

export async function createPersonalResources(
  fixture: WorkspaceFixture,
  owner: TestUser,
  entryDate = date,
) {
  const { id: workspaceId, projectId, taskId } = fixture;
  const params = { id: workspaceId, projectId, taskId, invoiceId: fixture.invoiceId };
  const options = { cookie: owner.cookie, headers: writeHeaders, params };
  async function save(operationId: string, body: object, status = 201) {
    const response = await operationRequest(
      operationId,
      {
        ...options,
        body: JSON.stringify(body),
      },
      false,
    );
    expect(response.status, operationId).toBe(status);
    return (await response.json()).data.id as string;
  }
  const repositoryLinkId = await save("createRepositoryLink", {
    creationKey: uuidv7(),
    url: "https://github.com/example/matrix",
  });
  const pullRequestLinkId = await save("createPullRequestLink", {
    creationKey: uuidv7(),
    url: "https://github.com/example/matrix/pull/1",
  });
  const tokenId = await save("issueProjectTerminalToken", { purpose: "TASK_READ" });
  const eligibleEntryId = await save("createTimeEntry", {
    creationKey: uuidv7(),
    startsAt: `${entryDate}T11:00:00Z`,
    endsAt: `${entryDate}T12:00:00Z`,
    billable: true,
  });
  await save("finalizeInvoice", { action: "finalize" }, 200);
  const paymentId = await save("recordInvoicePayment", {
    requestId: uuidv7(),
    amount: "1",
    paymentDate: entryDate,
  });

  const start = await db.projectTimerRequest.create({
    data: { workspaceId, projectId, requestKey: uuidv7(), action: "start", inputRevision: 0 },
  });
  const session = await db.completedTimerSession.create({
    data: {
      workspaceId,
      projectId,
      startRequestKey: start.requestKey,
      stoppedAt: new Date(`${entryDate}T12:00:00Z`),
    },
  });
  const link = await db.completedTimerSessionPullRequest.create({
    data: {
      workspaceId,
      projectId,
      sessionId: session.id,
      repositoryId: "44",
      repositoryName: "example/matrix",
      number: 1n,
      connectionRevision: 1,
      creationKey: uuidv7(),
    },
  });

  function attachment(parent: { taskId: string } | { sessionId: string }) {
    return db.gitHubAttachment.create({
      data: {
        workspaceId,
        projectId,
        ...parent,
        createdBy: owner.userId,
        repositoryId: "44",
        accountId: "33",
        repositoryName: "example/matrix",
        kind: "ISSUE",
        issueNumber: 42n,
        issueNodeId: "matrix-issue",
        targetKey: createHash("sha256").update("42").digest("hex"),
        creationKey: uuidv7(),
        connectionRevision: 1,
        creationFingerprint: createHash("sha256")
          .update(JSON.stringify(["ISSUE", "42", 1]))
          .digest("hex"),
      },
    });
  }
  const taskAttachment = await attachment({ taskId });
  const sessionAttachment = await attachment({ sessionId: session.id });
  const device = await enrollDevice(workspaceId, owner);
  const streamId = randomUUID();
  const agentSessionId = randomUUID();
  expect((await submitBaseline(device.credential, streamId, agentSessionId)).status).toBe(204);
  const heartbeat = await operationRequest(
    "receiveHerdrSubmission",
    {
      headers: { authorization: `Bearer ${device.credential}`, "content-type": "application/json" },
      body: JSON.stringify({
        version: 1,
        submissionId: randomUUID(),
        streamId,
        sequence: 1,
        kind: "heartbeat",
        sentAt: new Date().toISOString(),
      }),
    },
    false,
  );
  expect(heartbeat.status).toBe(204);
  const agent = { deviceId: device.id, streamId, agentSessionId };
  const herdrAssociationId = await save("createHerdrAssociation", {
    agent,
    target: { type: "project", projectId },
  });
  return {
    ...fixture,
    repositoryLinkId,
    pullRequestLinkId,
    tokenId,
    eligibleEntryId,
    paymentId,
    sessionId: session.id,
    sessionAssociationId: link.id,
    taskAttachmentId: taskAttachment.id,
    sessionAttachmentId: sessionAttachment.id,
    herdrAssociationId,
    agent,
  };
}

export async function createTeamResources(
  fixture: WorkspaceFixture,
  owner: TestUser,
  member: TestUser,
  invitee: TestUser,
) {
  const membership = await db.workspaceMember.findUniqueOrThrow({
    where: { workspaceId_userId: { workspaceId: fixture.id, userId: member.userId } },
  });
  const mail = vi
    .fn<(message: { to: string; code: string }) => Promise<void>>()
    .mockResolvedValue(undefined);
  const mailer = vi.spyOn(verificationMail, "getVerificationMailer").mockReturnValue(mail);
  try {
    const options = { cookie: invitee.cookie, headers: writeHeaders };
    const verification = await operationRequest(
      "verifyAccountEmail",
      {
        ...options,
        body: JSON.stringify({ action: "request" }),
      },
      false,
    );
    expect(verification.status).toBe(200);
    expect(mail.mock.lastCall?.[0].to).toBe(invitee.email);
    const confirmed = await operationRequest(
      "verifyAccountEmail",
      {
        ...options,
        body: JSON.stringify({ action: "confirm", code: mail.mock.lastCall![0].code }),
      },
      false,
    );
    expect(confirmed.status).toBe(200);
    expect(await confirmed.json()).toEqual({ data: { status: "verified" } });
  } finally {
    mailer.mockRestore();
  }
  const invitation = await operationRequest(
    "issueTeamInvitation",
    {
      cookie: owner.cookie,
      params: { id: fixture.id },
      headers: writeHeaders,
      body: JSON.stringify({ email: invitee.email }),
    },
    false,
  );
  expect(invitation.status).toBe(201);
  return {
    ...fixture,
    memberId: member.userId,
    membershipVersion: membership.membershipVersion,
    invitationId: (await invitation.json()).data.id as string,
  };
}

export type PersonalResources = Awaited<ReturnType<typeof createPersonalResources>>;
export type TeamResources = Awaited<ReturnType<typeof createTeamResources>>;

export async function alertFixture(fixture: PersonalResources) {
  const { deviceId, streamId, agentSessionId } = fixture.agent;
  const base = herdrBaseline([agentSessionId]);
  const sentAt = new Date().toISOString();
  const blocked = herdrObservation(base, base.observations[0]!, 2, "blocked", sentAt);
  const receipt = await db.herdrSubmission.create({
    data: {
      kind: blocked.kind,
      sequence: blocked.sequence,
      observations: blocked.observations,
      submissionId: blocked.submissionId,
      workspaceId: fixture.id,
      deviceId,
      streamId,
      sentAt: new Date(sentAt),
      gapBeforeBaseline: false,
      digest: Buffer.alloc(32),
    },
  });
  const alert = await db.herdrAlert.findFirstOrThrow({
    where: { deviceId, receiptId: receipt.id },
  });
  return String(alert.id);
}
