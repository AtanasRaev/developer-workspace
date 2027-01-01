import { z } from "zod";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PrismaPg } from "@prisma/adapter-pg";
import { GET as listUsers } from "@/app/api/v1/admin/users/route";
import { GET as getMe } from "@/app/api/v1/me/route";
import { GET as getWorkspace } from "@/app/api/v1/workspaces/[id]/route";
import { GET as listWorkspaces } from "@/app/api/v1/workspaces/route";
import { PrismaClient } from "@/generated/prisma/client";
import { apiHandler } from "@/lib/api/handler";
import { getAuth, getReadOnlySessionAuth } from "@/lib/auth";
import { getDb, poolConfig } from "@/lib/db";
import { checkReadiness } from "@/lib/readiness";
import { uuidv7 } from "@/lib/uuidv7";
import { apiRequest } from "../setup/api-request";
import { BASE_URL, SESSION_COOKIE } from "../setup/auth-request";
import { type CapturedLogs, captureLogs, type LogLine } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, PASSWORD, type TestUser } from "../setup/users";

const db = getDb();
const EMAIL = "owner@example.com";
const NAME = "Secret Owner Name";
const FAILURE_TEXT = `failure for ${EMAIL} at postgresql://leak:leakpass@leak-host.invalid/db`;

let logs: CapturedLogs;
let user: TestUser;

beforeEach(async () => {
  await resetTestDatabase(db);
  user = await createSignedInUser(db, EMAIL, NAME);
  logs = captureLogs();
});

afterEach(() => {
  logs.restore();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db.$disconnect();
});

function sensitiveValues(): string[] {
  const token = user.cookie.slice(SESSION_COOKIE.length + 1);
  return [
    PASSWORD,
    EMAIL,
    NAME,
    token,
    decodeURIComponent(token).split(".")[0]!,
    process.env.BETTER_AUTH_SECRET!,
    "198.51.100.",
    "leakpass",
    "leak-host",
    "failure for",
    "\n    at ",
  ];
}

async function expectNoSensitiveOutput(responses: Response[]): Promise<void> {
  const bodies = await Promise.all(responses.map((res) => res.clone().text()));
  const output = [logs.text(), ...bodies].join("\n");
  for (const value of sensitiveValues()) {
    expect(output).not.toContain(value);
  }
  for (const line of logs.lines()) {
    expect(line).not.toHaveProperty("err");
    expect(line).not.toHaveProperty("stack");
  }
}

function linesFor(requestId: string): LogLine[] {
  return logs.lines().filter((line) => line.requestId === requestId);
}

describe("API logs", () => {
  it("contain no sensitive values for successful and rejected requests", async () => {
    const forged = uuidv7();
    const responses = [
      await apiRequest(getMe, "/me", { cookie: user.cookie }),
      await apiRequest(listWorkspaces, "/workspaces", { cookie: user.cookie }),
      await apiRequest(getWorkspace, `/workspaces/${forged}`, {
        cookie: user.cookie,
        params: { id: forged },
      }),
      await apiRequest(getMe, "/me"),
    ];
    expect(responses.map((res) => res.status)).toEqual([200, 200, 404, 401]);
    await expectNoSensitiveOutput(responses.slice(2));

    for (const res of responses) {
      const requestId = res.headers.get("x-request-id")!;
      const lines = linesFor(requestId);
      expect(lines.filter((line) => line.event === "api.request")).toHaveLength(1);
    }
    const meLine = linesFor(responses[0]!.headers.get("x-request-id")!)[0]!;
    expect(meLine).toMatchObject({ userId: user.userId, route: "/api/v1/me", status: 200 });
    expect(Object.keys(meLine).sort()).toEqual(
      [
        "durationMs",
        "event",
        "level",
        "method",
        "msg",
        "requestId",
        "route",
        "status",
        "time",
        "userId",
      ].sort(),
    );
  });

  it("contain no sensitive values when the session read fails", async () => {
    vi.spyOn(getAuth().api, "getSession").mockRejectedValue(new Error(FAILURE_TEXT));
    const res = await apiRequest(getMe, "/me", { cookie: user.cookie });
    expect(res.status).toBe(500);
    expect((await res.clone().json()).error.code).toBe("INTERNAL_ERROR");
    await expectNoSensitiveOutput([res]);
    const lines = linesFor(res.headers.get("x-request-id")!);
    expect(lines.map((line) => line.event)).toEqual(["api.unhandled_error", "api.request"]);
    expect(lines[0]).toMatchObject({ error: { name: "Error" } });
  });

  it("contain no sensitive values when the setup repair fails", async () => {
    await db.userPreferences.deleteMany({ where: { userId: user.userId } });
    vi.spyOn(db, "$transaction").mockRejectedValue(new Error(FAILURE_TEXT));
    const res = await apiRequest(getMe, "/me", { cookie: user.cookie });
    expect(res.status).toBe(500);
    await expectNoSensitiveOutput([res]);
    const lines = linesFor(res.headers.get("x-request-id")!);
    expect(lines.every((line) => line.userId === undefined || line.userId === user.userId)).toBe(
      true,
    );
  });

  it("contain no sensitive values when a query fails", async () => {
    const failing = apiHandler({
      route: "/test/failing-query",
      auth: true,
      async handle() {
        await Promise.reject(new Error(FAILURE_TEXT));
        return { data: null };
      },
    });
    const res = await apiRequest(failing, "/failing", { cookie: user.cookie });
    expect(res.status).toBe(500);
    await expectNoSensitiveOutput([res]);
    const lines = linesFor(res.headers.get("x-request-id")!);
    expect(lines).toHaveLength(2);
    expect(lines.every((line) => line.userId === user.userId)).toBe(true);
  });
});

describe("one request ID for all logs of a request (plan: v0.0 definition of done, item 7)", () => {
  it("gives user B a 404 with the requestId for user A's workspace, and each log line has it", async () => {
    const userB = await createSignedInUser(db, "second@example.com", "Second Secret Name");
    const workspaceA = await db.workspace.findFirstOrThrow({ where: { ownerId: user.userId } });
    // Capture only the lines of the request under test.
    logs.restore();
    logs = captureLogs();

    const res = await apiRequest(getWorkspace, `/workspaces/${workspaceA.id}`, {
      cookie: userB.cookie,
      params: { id: workspaceA.id },
    });

    expect(res.status).toBe(404);
    const requestId = res.headers.get("x-request-id");
    expect(requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    const body = await res.json();
    expect(body).toEqual({
      error: { code: "WORKSPACE_NOT_FOUND", message: expect.any(String), requestId },
    });
    expect(JSON.stringify(body)).not.toContain(workspaceA.id);

    const lines = logs.lines();
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(line.requestId).toBe(requestId);
      expect(line.userId).toBe(userB.userId);
    }
    expect(lines).toContainEqual(
      expect.objectContaining({
        event: "api.request",
        route: "/api/v1/workspaces/[id]",
        status: 404,
      }),
    );
    expect(logs.text()).not.toContain(workspaceA.id);
  });
});

describe("readiness against a real database and a refused connection", () => {
  it("is true for the test database", async () => {
    expect(await checkReadiness(db)).toBe(true);
  });

  it("is false for a refused connection, and logs no address (tests/unit/readiness.test.ts proves the timeout)", async () => {
    const unreachable = new PrismaClient({
      adapter: new PrismaPg(poolConfig("postgresql://u:secretpw@127.0.0.1:1/x_test")),
    });
    try {
      const start = performance.now();
      expect(await checkReadiness(unreachable)).toBe(false);
      expect(performance.now() - start).toBeLessThan(2_500);
      const text = logs.text();
      expect(text).toContain("readiness_failed");
      for (const value of ["secretpw", "127.0.0.1", "u:", "x_test"]) {
        expect(text).not.toContain(value);
      }
    } finally {
      await unreachable.$disconnect();
    }
  });
});

describe("x-expected-user-id", () => {
  async function countSessionReads() {
    const regular = vi.spyOn((await getAuth().$context).internalAdapter, "findSession");
    const deferred = vi.spyOn(
      (await getReadOnlySessionAuth().$context).internalAdapter,
      "findSession",
    );
    return () => regular.mock.calls.length + deferred.mock.calls.length;
  }

  it("reads a fresh matching session once and repairs missing preferences", async () => {
    const count = await countSessionReads();
    const where = { userId: user.userId };
    await db.userPreferences.deleteMany({ where });
    const response = await apiRequest(getMe, "/me", {
      cookie: user.cookie,
      headers: { "x-expected-user-id": user.userId },
    });
    expect(response.status).toBe(200);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(await db.userPreferences.count({ where })).toBe(1);
    expect(count()).toBe(1);
  });

  it("only renews the session and repairs preferences for the expected account", async () => {
    const where = { userId: user.userId };
    await db.session.updateMany({
      where,
      data: { expiresAt: new Date(Date.now() + 5 * 86400000) },
    });
    await db.userPreferences.deleteMany({ where });
    const session = () =>
      db.session.findFirstOrThrow({
        where,
        select: { id: true, expiresAt: true, updatedAt: true },
      });
    const before = await session();
    const count = await countSessionReads();
    const handle = vi.fn(async () => ({ data: true }));
    const write = apiHandler({ route: "/api/v1/test", auth: true, handle });
    const headers = { "x-expected-user-id": uuidv7(), origin: BASE_URL };
    for (const method of ["GET", "POST"] as const) {
      const response = await apiRequest(
        method === "GET" ? getMe : write,
        method === "GET" ? "/me" : "/test",
        { method, cookie: user.cookie, headers },
      );
      expect(response.status).toBe(401);
      expect(response.headers.has("set-cookie")).toBe(false);
      expect(await session()).toEqual(before);
      expect(count()).toBe(method === "GET" ? 1 : 2);
      expect(await db.userPreferences.count({ where })).toBe(0);
    }
    expect(handle).not.toHaveBeenCalled();
    const accepted = await apiRequest(getMe, "/me", {
      cookie: user.cookie,
      headers: { "x-expected-user-id": user.userId },
    });
    expect(accepted.status).toBe(200);
    expect(accepted.headers.has("set-cookie")).toBe(true);
    expect(count()).toBe(4); // Two refusals and a read followed by renewal.
    expect((await session()).expiresAt.getTime()).toBeGreaterThan(before.expiresAt.getTime());
    expect(await db.userPreferences.count({ where })).toBe(1);
  });

  it("checks the hidden role before the account without repairing preferences", async () => {
    const where = { userId: user.userId };
    await db.userPreferences.deleteMany({ where });
    const read = () =>
      apiRequest(listUsers, "/admin/users", {
        cookie: user.cookie,
        headers: { "x-expected-user-id": uuidv7() },
      });
    expect((await read()).status).toBe(404);
    expect(await db.userPreferences.count({ where })).toBe(0);
    await db.user.update({ where: { id: user.userId }, data: { platformRole: "ADMIN" } });
    expect((await read()).status).toBe(401);
    expect(await db.userPreferences.count({ where })).toBe(0);
  });

  it("only lets the authenticated user write and rejects a mismatch before validation", async () => {
    const handle = vi.fn(async () => ({ data: true }));
    const write = apiHandler({
      route: "/api/v1/test/[id]",
      auth: true,
      params: z.object({ id: z.string() }),
      body: z.object({ save: z.literal(true) }),
      handle,
    });
    const send = (id?: string, invalid = false) =>
      apiRequest(write, "/test/item", {
        method: "POST",
        cookie: user.cookie,
        headers: {
          origin: BASE_URL,
          "content-type": "application/json",
          ...(id === undefined ? {} : { "x-expected-user-id": id }),
        },
        params: invalid ? {} : { id: "item" },
        body: invalid ? "{" : '{"save":true}',
      });
    const other = uuidv7();
    for (const id of [other, "invalid-account-marker", ""]) {
      for (const invalid of [false, true]) {
        const response = await send(id, invalid);
        expect(response.status).toBe(401);
        const body = await response.text();
        expect(JSON.parse(body).error).toMatchObject({
          code: "UNAUTHENTICATED",
          details: [{ path: [], code: "account_changed" }],
        });
        expect(body).not.toContain(user.userId);
        if (id) {
          expect(body).not.toContain(id);
          expect(logs.text()).not.toContain(id);
        }
      }
    }
    expect(handle).not.toHaveBeenCalled();
    expect((await send(user.userId)).status).toBe(200);
    expect((await send()).status).toBe(200);
    expect(handle).toHaveBeenCalledTimes(2);
  });

  it("checks GET and bearer principals after authentication and preserves hidden routes", async () => {
    const handle = vi.fn(async () => ({ data: true }));
    const config = { route: "/api/v1/test", auth: true, handle } as const;
    const read = apiHandler({
      ...config,
      authenticateBearer: async () => ({
        userId: user.userId,
        authMethod: "token",
        purpose: "TASK_READ",
        control: false,
        projectId: uuidv7(),
        workspaceId: uuidv7(),
      }),
    });
    const other = uuidv7();
    const headers = { "x-expected-user-id": other };
    const match = { "x-expected-user-id": user.userId };
    expect((await apiRequest(read, "/test", { headers: match })).status).toBe(401);
    expect((await apiRequest(read, "/test", { cookie: user.cookie, headers })).status).toBe(401);
    const authorization = "Bearer synthetic";
    expect(
      (await apiRequest(read, "/test", { headers: { authorization, ...headers } })).status,
    ).toBe(401);
    const restricted = (allowed: boolean) =>
      apiHandler({
        ...config,
        authenticateSession: async () =>
          allowed ? { userId: user.userId, authMethod: "session", sessionId: uuidv7() } : null,
      });
    expect((await apiRequest(restricted(false), "/test", { headers })).status).toBe(404);
    expect((await apiRequest(restricted(true), "/test", { headers })).status).toBe(401);
    expect(logs.text()).not.toContain(other);
    expect(handle).not.toHaveBeenCalled();
    expect((await apiRequest(read, "/test", { headers: { authorization, ...match } })).status).toBe(
      200,
    );
    expect(handle).toHaveBeenCalledOnce();
  });
});
