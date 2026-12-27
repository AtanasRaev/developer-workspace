import { createHash, createHmac } from "node:crypto";
import { Ajv2020 } from "ajv/dist/2020";
import {
  buildOpenApiDocument,
  ERROR_MESSAGES,
  ERROR_STATUS,
  type ErrorCode,
} from "@devws/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { POST as reportIntake } from "@/app/api/v1/reports/route";
import { POST as reportStatus } from "@/app/api/v1/reports/status/route";
import { POST as herdrIntake } from "@/app/api/v1/herdr/intake/route";
import { GET as openApi } from "@/app/api/v1/openapi.json/route";
import { GET as timerGet, PATCH as timerPatch } from "@/app/api/v1/workspaces/[id]/timer/route";
import { GET as taskList } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/route";
import { GET as taskGet } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/[taskId]/route";
import {
  GET as deviceList,
  POST as deviceEnroll,
} from "@/app/api/v1/workspaces/[id]/herdr-devices/route";
import { DELETE as deviceRevoke } from "@/app/api/v1/workspaces/[id]/herdr-devices/[deviceId]/route";
import { receiveReport } from "@/modules/integrations/reports";
import { syncReportStatus } from "@/modules/integrations/report-status";
import { apiRequest, type ApiRequestOptions } from "../setup/api-request";

// Keep credential readers, request parsing, rate limits and the route handlers real.
// Substitute storage and the domain operations behind those readers.
const storage = vi.hoisted(() => ({
  query: vi.fn(),
  transactionQuery: vi.fn(),
  token: vi.fn(),
  getTimer: vi.fn(),
  updateTimer: vi.fn(),
  listTasks: vi.fn(),
  getTask: vi.fn(),
  listDevices: vi.fn(),
  enrollDevice: vi.fn(),
  revokeDevice: vi.fn(),
  requireAuth: vi.fn(),
  requireWorkspaceRole: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    $queryRaw: storage.query,
    $transaction: (fn: (tx: unknown) => unknown) => fn({ $queryRaw: storage.transactionQuery }),
    projectTerminalToken: { findUnique: storage.token },
  }),
}));
vi.mock("@/modules/workspaces/authorization", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/workspaces/authorization")>()),
  requireAuth: storage.requireAuth,
  requireWorkspaceRole: storage.requireWorkspaceRole,
}));
vi.mock("@/lib/env/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/env/server")>()),
  getAuthEnv: () => ({ BETTER_AUTH_URL: "http://localhost:3000" }),
}));
vi.mock("@/modules/integrations/reports", () => ({ receiveReport: vi.fn() }));
vi.mock("@/modules/integrations/report-status", () => ({ syncReportStatus: vi.fn() }));
vi.mock("@/modules/time-tracking/timer", () => ({
  getTerminalProjectTimer: storage.getTimer,
  updateTerminalProjectTimer: storage.updateTimer,
  getProjectTimer: vi.fn(),
  updateProjectTimer: vi.fn(),
}));
vi.mock("@/modules/tasks", () => ({
  listTasks: storage.listTasks,
  getTask: storage.getTask,
  createTask: vi.fn(),
  updateTask: vi.fn(),
}));
vi.mock("@/modules/herdr/devices", () => ({
  listHerdrDevices: storage.listDevices,
  enrollHerdrDevice: storage.enrollDevice,
  revokeHerdrDevice: storage.revokeDevice,
}));

const workspaceId = "00000000-0000-4000-8000-000000000001";
const projectId = "00000000-0000-4000-8000-000000000002";
const ownerId = "00000000-0000-4000-8000-000000000003";
const deviceId = "00000000-0000-4000-8000-000000000004";
const reportSecret = "42".repeat(32);
const deviceSecret = "a".repeat(43);
const deviceCredential = `herdr1.${deviceId}.${deviceSecret}`;
const now = "2026-01-01T10:00:00.000Z";
const target = { workspaceId, projectId };
const principal = { authMethod: "session", userId: ownerId, sessionId: "test-session" };
const document = buildOpenApiDocument("better-auth.session_token");
type Schema = Record<string, unknown>;
type Operation = {
  security?: Record<string, unknown>[];
  parameters?: Record<string, unknown>[];
  requestBody?: { "x-max-body-bytes": number; content: Record<string, { schema: Schema }> };
  responses: Record<string, { content?: Record<string, { schema: Schema }> }>;
};
const paths = document.paths as Record<string, Record<string, Operation>>;
const ajv = new Ajv2020({ strict: false, validateFormats: false });
function validate(schema: Schema, value: unknown) {
  const valid = ajv.compile({ ...schema, components: document.components });
  expect(valid(value), JSON.stringify(valid.errors)).toBe(true);
}

function operation(path: string, method: string) {
  return paths[`/api/v1${path}`]![method.toLowerCase()]!;
}

async function checkResponse(
  response: Response,
  op: Operation,
  status: number,
  expected?: unknown,
) {
  expect(response.status).toBe(status);
  expect(response.headers.get("x-request-id")).toBeTruthy();
  expect(response.headers.get("cache-control")).toBe("no-store");
  const documented = op.responses[status];
  expect(documented, `HTTP ${status}`).toBeDefined();
  const schema = documented!.content?.["application/json"]?.schema;
  if (status === 204) {
    expect(documented!.content).toBeUndefined();
    expect(await response.text()).toBe("");
  } else {
    expect(schema).toBeDefined();
    expect(response.headers.get("content-type")).toContain("application/json");
    const body = await response.json();
    validate(schema!, body);
    if (expected !== undefined) expect(body).toEqual(expected);
    return body;
  }
}

async function checkError(response: Response, op: Operation, code: ErrorCode) {
  const body = await checkResponse(response, op, ERROR_STATUS[code]);
  expect(body.error).toMatchObject({
    code,
    message: ERROR_MESSAGES[code],
    requestId: response.headers.get("x-request-id"),
  });
}

function padded(value: unknown, length: number) {
  const body = JSON.stringify(value);
  return body + " ".repeat(length - Buffer.byteLength(body));
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("REPORT_INTAKE_WORKSPACE_ID", workspaceId);
  vi.stubEnv("REPORT_INTAKE_PROJECT_ID", projectId);
  vi.stubEnv("REPORT_STATUS_SYNC_OWNER_ID", ownerId);
  vi.stubEnv("REPORT_INTAKE_SECRET", reportSecret);
  storage.requireWorkspaceRole.mockResolvedValue({ workspaceId });
  storage.requireAuth.mockRejectedValue(new ApiError("UNAUTHENTICATED"));
});
afterEach(() => vi.unstubAllEnvs());

describe("signed report operations", () => {
  const report = { externalId: "sample-1", title: " Report ", description: " Description " };
  const path = "/reports";
  const statusPath = "/reports/status";
  const reportOp = operation(path, "POST");
  const statusOp = operation(statusPath, "POST");

  function signed(
    route: typeof path | typeof statusPath,
    body: string,
    headers: Record<string, string> = {},
  ) {
    const purpose = route === path ? "report.v1" : `report.status.v1\n${ownerId}`;
    const digest = createHmac("sha256", Buffer.from(reportSecret, "hex"))
      .update(`${purpose}\n${workspaceId}\n${projectId}\n`)
      .update(body)
      .digest("hex");
    return apiRequest(route === path ? reportIntake : reportStatus, route, {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "x-report-signature-256": `sha256=${digest}`,
        ...headers,
      },
    });
  }

  it("accepts and acknowledges reports at the published byte limit", async () => {
    expect(reportOp.security).toEqual([{ reportSignature: [] }]);
    validate(reportOp.requestBody!.content["application/json"]!.schema, report);
    const limit = reportOp.requestBody!["x-max-body-bytes"];
    vi.mocked(receiveReport).mockResolvedValueOnce("accepted").mockResolvedValueOnce("duplicate");
    const body = padded(report, limit);
    await checkResponse(await signed(path, body), reportOp, 202, { data: { outcome: "accepted" } });
    expect(receiveReport).toHaveBeenCalledWith(target, {
      externalId: report.externalId,
      title: "Report",
      description: "Description",
    });
    await checkResponse(await signed(path, body), reportOp, 200, {
      data: { outcome: "duplicate" },
    });
    await checkError(await signed(path, body + " "), reportOp, "PAYLOAD_TOO_LARGE");
    expect(receiveReport).toHaveBeenCalledTimes(2);
  });

  it("checks the real report authentication and request schema", async () => {
    const body = JSON.stringify(report);
    await checkError(
      await signed(path, body, { "x-report-signature-256": "" }),
      reportOp,
      "UNAUTHENTICATED",
    );
    await checkError(
      await signed(path, body, { "x-report-signature-256": `sha256=${"0".repeat(64)}` }),
      reportOp,
      "UNAUTHENTICATED",
    );
    await checkError(await signed(path, body, { cookie: "test=1" }), reportOp, "UNAUTHENTICATED");
    await checkError(
      await signed(path, JSON.stringify({ ...report, title: " " })),
      reportOp,
      "VALIDATION_ERROR",
    );
    await checkError(
      await signed(path, body, { "content-type": "text/plain" }),
      reportOp,
      "VALIDATION_ERROR",
    );
    expect(receiveReport).not.toHaveBeenCalled();
    vi.mocked(receiveReport).mockRejectedValueOnce(new ApiError("CONFLICT"));
    await checkError(await signed(path, body), reportOp, "CONFLICT");
    vi.mocked(receiveReport).mockResolvedValueOnce("invalid" as never);
    await checkError(await signed(path, body), reportOp, "INTERNAL_ERROR");
  });

  it("authenticates status requests and validates every status result", async () => {
    const input = { externalId: report.externalId, sentAt: Math.floor(Date.now() / 1000) };
    expect(statusOp.security).toEqual([{ reportSignature: [] }]);
    validate(statusOp.requestBody!.content["application/json"]!.schema, input);
    const limit = statusOp.requestBody!["x-max-body-bytes"];
    const body = padded(input, limit);
    for (const result of [
      { outcome: "waiting", processingStatus: "Pending" },
      { outcome: "current", status: "TODO", revision: 1 },
      { outcome: "update", status: "DONE", revision: 2 },
    ] as const) {
      vi.mocked(syncReportStatus).mockResolvedValueOnce(result);
      await checkResponse(await signed(statusPath, body), statusOp, 200, { data: result });
      expect(syncReportStatus).toHaveBeenLastCalledWith(target, ownerId, input);
    }
    await checkError(await signed(statusPath, body + " "), statusOp, "PAYLOAD_TOO_LARGE");
    await checkError(
      await signed(statusPath, body, { "x-report-signature-256": "" }),
      statusOp,
      "UNAUTHENTICATED",
    );
    await checkError(
      await signed(statusPath, body, { "x-report-signature-256": `sha256=${"0".repeat(64)}` }),
      statusOp,
      "UNAUTHENTICATED",
    );
    await checkError(
      await signed(statusPath, JSON.stringify({ ...input, sentAt: input.sentAt - 301 })),
      statusOp,
      "UNAUTHENTICATED",
    );
    await checkError(
      await signed(statusPath, JSON.stringify({ externalId: report.externalId })),
      statusOp,
      "VALIDATION_ERROR",
    );
    expect(syncReportStatus).toHaveBeenCalledTimes(3);
    vi.mocked(syncReportStatus).mockResolvedValueOnce({ outcome: "update" } as never);
    await checkError(await signed(statusPath, body), statusOp, "INTERNAL_ERROR");
  });
});

describe("Herdr device intake", () => {
  const path = "/herdr/intake";
  const op = operation(path, "POST");
  const input = {
    version: 1,
    submissionId: deviceId,
    streamId: workspaceId,
    sentAt: now,
    sequence: 0,
    kind: "baseline",
    gapBeforeBaseline: false,
    observations: [],
  };
  const device = {
    workspaceId,
    userId: ownerId,
    revokedAt: null,
    streamId: null,
    credentialDigest: createHash("sha256").update(deviceSecret).digest(),
  };

  function send(body: string, headers: Record<string, string> = {}) {
    return apiRequest(herdrIntake, path, {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${deviceCredential}`,
        ...headers,
      },
    });
  }

  beforeEach(() => {
    storage.query.mockImplementation((sql: TemplateStringsArray) =>
      sql.join("").includes('"RateLimit"') ? [{ count: 1 }] : [device],
    );
    storage.transactionQuery.mockImplementation((sql: TemplateStringsArray) => {
      const statement = sql.join("");
      if (statement.includes('FROM "HerdrDevice"')) return [device];
      if (statement.includes('INSERT INTO "HerdrSubmission"')) return [{ id: deviceId }];
      return [];
    });
  });

  it("authenticates and stores a submission at the published limit", async () => {
    expect(op.security).toEqual([{ herdrBearer: [] }]);
    validate(op.requestBody!.content["application/json"]!.schema, input);
    const body = padded(input, op.requestBody!["x-max-body-bytes"]);
    await checkResponse(await send(body), op, 204);
    expect(storage.transactionQuery).toHaveBeenCalledTimes(3);
    expect(storage.transactionQuery.mock.calls[2]!.slice(2, 8)).toEqual([
      workspaceId,
      deviceId,
      input.submissionId,
      input.streamId,
      input.sequence,
      input.kind,
    ]);
    await checkError(await send(body + " "), op, "PAYLOAD_TOO_LARGE");
    expect(storage.transactionQuery).toHaveBeenCalledTimes(3);
  });

  it("accepts only opaque slots on durable baselines", async () => {
    const reading = {
      provider: "herdr-core",
      agentSessionId: deviceId,
      observationId: workspaceId,
      agentType: "codex",
      status: "working",
      observedAt: now,
      order: 1,
      slotId: "f".repeat(64),
    };
    const baseline = {
      ...input,
      durableSessions: true,
      endedSessionIds: [ownerId],
      observations: [reading],
    };
    validate(op.requestBody!.content["application/json"]!.schema, baseline);
    await checkResponse(await send(JSON.stringify(baseline)), op, 204);
    for (const invalid of [
      { ...input, observations: [reading] },
      { ...input, endedSessionIds: [ownerId] },
      { ...baseline, endedSessionIds: [ownerId, ownerId] },
      { ...baseline, observations: [{ ...reading, processId: 42 }] },
      ...[undefined, "t1", "F".repeat(64), "f".repeat(63), "f".repeat(65)].map((slotId) => ({
        ...baseline,
        observations: [{ ...reading, slotId }],
      })),
    ])
      await checkError(await send(JSON.stringify(invalid)), op, "VALIDATION_ERROR");
  });

  it("rejects invalid credentials, inputs and rate limits", async () => {
    const body = JSON.stringify(input);
    await checkError(await send(body, { authorization: "" }), op, "UNAUTHENTICATED");
    await checkError(
      await send(body, { authorization: `Bearer herdr1.${deviceId}.${"b".repeat(43)}` }),
      op,
      "UNAUTHENTICATED",
    );
    await checkError(await send(body, { cookie: "test=1" }), op, "UNAUTHENTICATED");
    await checkError(await send(JSON.stringify({ ...input, version: 2 })), op, "VALIDATION_ERROR");
    storage.query.mockReturnValueOnce([{ count: 601 }]);
    await checkError(await send(body), op, "RATE_LIMITED");
    storage.query
      .mockReturnValueOnce([{ count: 1 }])
      .mockReturnValueOnce([device])
      .mockReturnValueOnce([{ count: 91 }]);
    await checkError(await send(body), op, "RATE_LIMITED");
    expect(storage.transactionQuery).not.toHaveBeenCalled();
  });
});

describe("terminal bearer operations", () => {
  const timerPath = "/workspaces/{id}/timer";
  const tasksPath = "/workspaces/{id}/projects/{projectId}/tasks";
  const timer = { revision: 0, state: "idle", control: true } as const;
  const task = { id: deviceId, title: "Task", type: "BUG", priority: "NORMAL", status: "TODO" };

  function token(purpose: "TIMER" | "TASK_READ") {
    const credential = `${purpose === "TIMER" ? "dwst_" : "dwsq_"}${deviceId}_${deviceSecret}`;
    storage.token.mockResolvedValue({
      digest: createHash("sha256").update(credential).digest(),
      purpose,
      control: true,
      expiresAt: new Date("2099-01-01T00:00:00Z"),
      revokedAt: null,
      userId: ownerId,
      workspaceId,
      projectId,
    });
    return `Bearer ${credential}`;
  }

  function call(
    handler: Parameters<typeof apiRequest>[0],
    path: string,
    options: ApiRequestOptions,
  ) {
    return apiRequest(
      handler,
      path
        .replace("{id}", workspaceId)
        .replace("{projectId}", projectId)
        .replace("{taskId}", deviceId),
      {
        ...options,
        params: { id: workspaceId, projectId, taskId: deviceId },
      },
    );
  }

  it("uses the timer credential and the real handler for reads and writes", async () => {
    const getOp = operation(timerPath, "GET");
    const patchOp = operation(timerPath, "PATCH");
    const timerQueryPath = `/workspaces/${workspaceId}/timer?projectId=${projectId}`;
    const authorization = token("TIMER");
    expect(getOp.security).toContainEqual({ terminalBearer: [] });
    expect(patchOp.security).toContainEqual({ terminalBearer: [] });
    expect(getOp.parameters).toContainEqual(
      expect.objectContaining({ name: "projectId", in: "query" }),
    );
    expect(patchOp.parameters).toContainEqual(
      expect.objectContaining({ name: "projectId", in: "query" }),
    );
    storage.getTimer.mockResolvedValue(timer);
    await checkResponse(
      await apiRequest(timerGet, timerQueryPath, {
        headers: { authorization },
        params: { id: workspaceId },
      }),
      getOp,
      200,
      { data: timer },
    );
    expect(storage.getTimer.mock.calls[0]?.[2]).toBe(projectId);
    const input = { action: "stop", revision: 0, requestKey: deviceId, billable: false };
    validate(patchOp.requestBody!.content["application/json"]!.schema, input);
    const limit = patchOp.requestBody!["x-max-body-bytes"];
    const body = padded(input, limit);
    const result = { ...timer, replayed: false };
    storage.updateTimer.mockResolvedValue(result);
    const options = {
      method: "PATCH",
      headers: { authorization, "content-type": "application/json" },
      body,
    };
    await checkResponse(
      await apiRequest(timerPatch, timerQueryPath, { ...options, params: { id: workspaceId } }),
      patchOp,
      200,
      { data: result },
    );
    expect(storage.updateTimer.mock.calls[0]?.[2]).toBe(projectId);
    await checkError(
      await call(timerPatch, timerPath, { ...options, body: body + " " }),
      patchOp,
      "PAYLOAD_TOO_LARGE",
    );
    await checkError(
      await call(timerPatch, timerPath, {
        ...options,
        headers: { ...options.headers, authorization: "Bearer invalid" },
      }),
      patchOp,
      "UNAUTHENTICATED",
    );
    await checkError(
      await call(timerGet, timerPath, {
        headers: { authorization: `Bearer dwst_${deviceId}_${"b".repeat(43)}` },
      }),
      getOp,
      "UNAUTHENTICATED",
    );
    await checkError(
      await call(timerGet, timerPath, { headers: { authorization }, cookie: "test=1" }),
      getOp,
      "VALIDATION_ERROR",
    );
    expect(storage.updateTimer).toHaveBeenCalledTimes(1);
  });

  it("uses the task-read credential for both task operations", async () => {
    const authorization = token("TASK_READ");
    const listOp = operation(tasksPath, "GET");
    const detailPath = tasksPath + "/{taskId}";
    const getOp = operation(detailPath, "GET");
    expect(listOp.security).toContainEqual({ taskReadBearer: [] });
    expect(getOp.security).toContainEqual({ taskReadBearer: [] });
    const pagination = { nextCursor: null };
    storage.listTasks.mockResolvedValue({ items: [task], pagination });
    await checkResponse(
      await call(taskList, tasksPath, { headers: { authorization } }),
      listOp,
      200,
      { data: [task], pagination },
    );
    const detail = { ...task, revision: 0, description: null, createdAt: now, updatedAt: now };
    storage.getTask.mockResolvedValue({ task: detail });
    await checkResponse(
      await call(taskGet, detailPath, { headers: { authorization } }),
      getOp,
      200,
      { data: detail },
    );
    await checkError(
      await call(taskGet, detailPath, { headers: { authorization: token("TIMER") } }),
      getOp,
      "UNAUTHENTICATED",
    );
    expect(storage.getTask).toHaveBeenCalledTimes(1);
  });
});

describe("device management and raw JSON responses", () => {
  const path = "/workspaces/{id}/herdr-devices";
  const actual = `/workspaces/${workspaceId}/herdr-devices`;
  const detail = path + "/{deviceId}";
  const device = { id: deviceId, createdAt: now, revokedAt: null };

  it("checks device list, enrollment and revocation responses", async () => {
    const params = { id: workspaceId, deviceId };
    const get = operation(path, "GET");
    const post = operation(path, "POST");
    const remove = operation(detail, "DELETE");
    for (const op of [get, post, remove]) expect(op.security).toEqual([{ sessionCookie: [] }]);
    await checkError(await apiRequest(deviceList, actual, { params }), get, "UNAUTHENTICATED");
    storage.requireAuth.mockResolvedValue(principal);
    storage.listDevices.mockResolvedValue([device]);
    await checkResponse(await apiRequest(deviceList, actual, { params }), get, 200, {
      data: [device],
    });
    const headers = { origin: "http://localhost:3000", "content-type": "application/json" };
    const enrolled = { ...device, credential: deviceCredential };
    storage.enrollDevice.mockResolvedValue(enrolled);
    const body = padded({ enroll: true }, post.requestBody!["x-max-body-bytes"]);
    const options = { params, headers, method: "POST", body };
    await checkResponse(await apiRequest(deviceEnroll, actual, options), post, 201, {
      data: enrolled,
    });
    await checkError(
      await apiRequest(deviceEnroll, actual, { ...options, body: body + " " }),
      post,
      "PAYLOAD_TOO_LARGE",
    );
    await checkError(
      await apiRequest(deviceEnroll, actual, { ...options, body: '{"enroll":false}' }),
      post,
      "VALIDATION_ERROR",
    );
    const revoked = { ...device, revokedAt: now };
    storage.revokeDevice.mockResolvedValue(revoked);
    const removeOptions = {
      params,
      headers,
      method: "DELETE",
      body: padded({}, remove.requestBody!["x-max-body-bytes"]),
    };
    await checkResponse(
      await apiRequest(deviceRevoke, `${actual}/${deviceId}`, removeOptions),
      remove,
      200,
      { data: revoked },
    );
    await checkError(
      await apiRequest(deviceRevoke, `${actual}/${deviceId}`, {
        ...removeOptions,
        body: removeOptions.body + " ",
      }),
      remove,
      "PAYLOAD_TOO_LARGE",
    );
  });

  it("checks the raw OpenAPI response directly", async () => {
    await checkResponse(
      await apiRequest(openApi, "/openapi.json"),
      operation("/openapi.json", "GET"),
      200,
      document,
    );
  });
});
