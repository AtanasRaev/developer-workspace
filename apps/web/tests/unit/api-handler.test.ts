import { ERROR_MESSAGES, ERROR_STATUS, ErrorCode, WorkspaceIdParams } from "@devws/contracts";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ApiError } from "@/lib/api/errors";
import { apiHandler } from "@/lib/api/handler";
import { getLogger } from "@/lib/logger";
import { type SessionPrincipal, requireAuth } from "@/modules/workspaces/authorization";
import { apiRequest } from "../setup/api-request";
import { type CapturedLogs, captureLogs } from "../setup/logs";

vi.mock("@/lib/env/server", () => ({
  getAuthEnv: () => ({ BETTER_AUTH_URL: "http://localhost:3000" }),
}));
vi.mock("@/modules/workspaces/authorization", () => ({ requireAuth: vi.fn() }));
const requireAuthMock = vi.mocked(requireAuth);

const USER_ID = "01890000-0000-7000-8000-0000000000a1";
const REQUEST_ID = "01890000-0000-7000-8000-0000000000b1";
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function principal(userId = USER_ID): SessionPrincipal {
  return { userId, authMethod: "session", sessionId: `session-${userId}` };
}

let logs: CapturedLogs;
beforeEach(() => {
  logs = captureLogs();
  requireAuthMock.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const requestLines = () => logs.lines().filter((line) => line.event === "api.request");

describe("apiHandler: success", () => {
  it("returns { data } with x-request-id and Cache-Control: no-store", async () => {
    const handler = apiHandler({
      route: "/api/v1/test",
      auth: false,
      handle: async () => ({ data: { ok: true } }),
    });
    const res = await apiRequest(handler, "/test");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { ok: true } });
    expect(res.headers.get("x-request-id")).toMatch(UUID_V7);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("adds pagination when the result has it", async () => {
    const handler = apiHandler({
      route: "/api/v1/test",
      auth: false,
      handle: async () => ({ data: [1], pagination: { nextCursor: null } }),
    });
    expect(await (await apiRequest(handler, "/test")).json()).toEqual({
      data: [1],
      pagination: { nextCursor: null },
    });
  });

  it("uses a valid incoming x-request-id", async () => {
    const handler = apiHandler({ route: "/r", auth: false, handle: async () => ({ data: 1 }) });
    const res = await apiRequest(handler, "/r", {
      headers: { "x-request-id": REQUEST_ID.toUpperCase() },
    });
    expect(res.headers.get("x-request-id")).toBe(REQUEST_ID);
    expect(requestLines()[0]).toMatchObject({ requestId: REQUEST_ID });
  });

  it("removes unknown keys with the response schema", async () => {
    const handler = apiHandler({
      route: "/r",
      auth: false,
      response: z.object({ id: z.string() }),
      handle: async () => ({ data: { id: "1", passwordHash: "secret-hash" } }),
    });
    const body = await (await apiRequest(handler, "/r")).text();
    expect(body).toBe('{"data":{"id":"1"}}');
  });

  it("returns a complete Response as it is, with the headers added", async () => {
    const handler = apiHandler({
      route: "/r",
      auth: false,
      handle: async () => Response.redirect("http://localhost:3000/x", 302),
    });
    const res = await apiRequest(handler, "/r");
    expect(res.status).toBe(302);
    expect(res.headers.get("x-request-id")).toMatch(UUID_V7);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("apiHandler: errors", () => {
  it.each(ErrorCode.options)("maps ApiError %s to its status and fixed message", async (code) => {
    const handler = apiHandler({
      route: "/r",
      auth: false,
      handle: async () => {
        throw new ApiError(code);
      },
    });
    const res = await apiRequest(handler, "/r");
    expect(res.status).toBe(ERROR_STATUS[code]);
    const body = await res.json();
    expect(body).toEqual({
      error: { code, message: ERROR_MESSAGES[code], requestId: res.headers.get("x-request-id") },
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("gives a generic 500 in production and logs only the class name", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const handler = apiHandler({
      route: "/r",
      auth: false,
      handle: async () => {
        throw Object.assign(new TypeError("secret owner@example.com postgres://u:p@h/db"), {
          code: "ECONNREFUSED",
        });
      },
    });
    const res = await apiRequest(handler, "/r");
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({
      error: {
        code: "INTERNAL_ERROR",
        message: ERROR_MESSAGES.INTERNAL_ERROR,
        requestId: res.headers.get("x-request-id"),
      },
    });
    const text = logs.text();
    expect(text).not.toContain("owner@example.com");
    expect(text).not.toContain("postgres://");
    expect(text).not.toMatch(/\n\s+at /);
    const errorLine = logs.lines().find((line) => line.event === "api.unhandled_error");
    expect(errorLine).toMatchObject({
      level: "error",
      route: "/r",
      error: { name: "TypeError", code: "ECONNREFUSED" },
    });
    for (const line of logs.lines()) {
      expect(line).not.toHaveProperty("err");
      expect(line).not.toHaveProperty("stack");
    }
  });

  it("gives 500 when the data does not match the response schema", async () => {
    const handler = apiHandler({
      route: "/r",
      auth: false,
      response: z.object({ id: z.uuid() }),
      handle: async () => ({ data: { id: "secret-value" } }),
    });
    const res = await apiRequest(handler, "/r");
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("secret-value");
  });
});

describe("apiHandler: validation", () => {
  const handler = apiHandler({
    route: "/api/v1/workspaces/[id]",
    auth: false,
    params: WorkspaceIdParams,
    query: z.object({ limit: z.string().regex(/^\d+$/).optional() }),
    handle: async ({ params, query }) => ({ data: { params, query } }),
  });

  it("gives VALIDATION_ERROR with the path and code only, never the input", async () => {
    const res = await apiRequest(handler, "/workspaces/x", { params: { id: "SECRET-INPUT" } });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).not.toContain("SECRET-INPUT");
    expect(JSON.parse(text).error).toMatchObject({
      code: "VALIDATION_ERROR",
      details: [{ path: ["id"], code: "invalid_format" }],
    });
  });

  it.each(["constructor", "toString", "__proto__"])(
    "rejects a single unknown key %s in a strict query",
    async (key) => {
      const strict = apiHandler({
        route: "/api/v1/test",
        auth: false,
        query: z.strictObject({ limit: z.string().optional() }),
        handle: async () => ({ data: {} }),
      });
      const response = await apiRequest(strict, `/test?${key}=x`);
      expect(response.status).toBe(400);
      expect((await response.json()).error.code).toBe("VALIDATION_ERROR");
    },
  );

  it("validates the query", async () => {
    const id = USER_ID;
    const bad = await apiRequest(handler, `/workspaces/${id}?limit=SECRET`, { params: { id } });
    expect(bad.status).toBe(400);
    expect(await bad.text()).not.toContain("SECRET");
    const ok = await apiRequest(handler, `/workspaces/${id}?limit=5&other=x`, { params: { id } });
    expect(await ok.json()).toEqual({ data: { params: { id }, query: { limit: "5" } } });
  });

  it.each([
    ["limit=5&limit=500", ["limit"]],
    ["limit=500&limit=5", ["limit"]],
    ["limit=5&lim%69t=6", ["limit"]],
    // A key that the query schema does not have is not shown, so the response does not echo it.
    ["other=a&other=b", []],
    ["ownerATexampleDOTcomSECRETTOKEN=a&ownerATexampleDOTcomSECRETTOKEN=b", []],
    ["SECRET%20KEY=a&SECRET%20KEY=b", []],
  ])("rejects a repeated query key (%s) with duplicate_parameter", async (search, path) => {
    const id = USER_ID;
    const res = await apiRequest(handler, `/workspaces/${id}?${search}`, { params: { id } });
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).not.toContain("SECRET");
    // Exactly path and code: no parameter value.
    expect(JSON.parse(text).error).toMatchObject({
      code: "VALIDATION_ERROR",
      details: [{ path, code: "duplicate_parameter" }],
    });
    expect(Object.keys(JSON.parse(text).error.details[0]).sort()).toEqual(["code", "path"]);
  });
});

describe("apiHandler: authentication", () => {
  const handler = apiHandler({
    route: "/api/v1/workspaces/[id]",
    auth: true,
    params: WorkspaceIdParams,
    handle: async ({ principal }) => ({ data: { userId: principal.userId } }),
  });

  it("checks authentication before validation (401 before 400)", async () => {
    requireAuthMock.mockRejectedValue(new ApiError("UNAUTHENTICATED"));
    const res = await apiRequest(handler, "/workspaces/bad?x=1", { params: { id: "bad" } });
    expect(res.status).toBe(401);
    expect((await res.json()).error.code).toBe("UNAUTHENTICATED");
  });

  it("gives the principal to the handler and adds userId to the request log", async () => {
    requireAuthMock.mockResolvedValue(principal());
    const res = await apiRequest(handler, `/workspaces/${USER_ID}`, { params: { id: USER_ID } });
    expect(await res.json()).toEqual({ data: { userId: USER_ID } });
    expect(requestLines()[0]).toMatchObject({ userId: USER_ID, status: 200 });
  });

  it.each([
    ["a success", () => Promise.resolve(principal()), 200],
    ["a 401", () => Promise.reject(new ApiError("UNAUTHENTICATED")), 401],
  ])("forwards set-cookie values from the session check on %s", async (_label, result, status) => {
    requireAuthMock.mockImplementation(async (_headers, options) => {
      options?.responseHeaders?.append("set-cookie", "better-auth.session_token=new; Path=/");
      options?.responseHeaders?.append("set-cookie", "other=1; Path=/");
      return result();
    });
    const res = await apiRequest(handler, `/workspaces/${USER_ID}`, { params: { id: USER_ID } });
    expect(res.status).toBe(status);
    expect(res.headers.getSetCookie()).toEqual([
      "better-auth.session_token=new; Path=/",
      "other=1; Path=/",
    ]);
  });

  it("gives 500 when the session check fails with an unknown error", async () => {
    requireAuthMock.mockRejectedValue(new Error("db down at db.example.internal"));
    const res = await apiRequest(handler, `/workspaces/${USER_ID}`, { params: { id: USER_ID } });
    expect(res.status).toBe(500);
    expect(logs.text()).not.toContain("db.example.internal");
  });
});

describe("apiHandler: request log", () => {
  it("writes exactly one line per request with fixed fields and the route pattern", async () => {
    const handler = apiHandler({
      route: "/api/v1/workspaces",
      auth: false,
      handle: async () => ({ data: [] }),
    });
    const res = await apiRequest(handler, "/workspaces?cursor=SECRET-CURSOR&limit=5");
    const lines = requestLines();
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(Object.keys(line).sort()).toEqual(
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
      ].sort(),
    );
    expect(line).toMatchObject({
      level: "info",
      event: "api.request",
      method: "GET",
      route: "/api/v1/workspaces",
      status: 200,
      requestId: res.headers.get("x-request-id"),
    });
    expect(typeof line.durationMs).toBe("number");
    expect(logs.text()).not.toContain("SECRET-CURSOR");
  });

  it("keeps request IDs and user IDs of 30 parallel requests apart", async () => {
    requireAuthMock.mockImplementation(async (headers) => {
      await sleep(Math.floor(Math.random() * 10));
      return principal(headers.get("x-test-user")!);
    });
    const handler = apiHandler({
      route: "/r",
      auth: true,
      handle: async ({ principal: p }) => {
        await sleep(Math.floor(Math.random() * 10));
        getLogger().info({ event: "inner", seen: p.userId }, "Inner");
        return { data: p.userId };
      },
    });
    const pairs = Array.from({ length: 30 }, (_, i) => {
      const n = String(i).padStart(12, "0");
      return { requestId: `01890000-0000-7000-8000-${n}`, userId: `01890000-0000-7000-9000-${n}` };
    });
    const responses = await Promise.all(
      pairs.map(({ requestId, userId }) =>
        apiRequest(handler, "/r", {
          headers: { "x-request-id": requestId, "x-test-user": userId },
        }),
      ),
    );
    for (const [i, res] of responses.entries()) {
      expect(res.headers.get("x-request-id")).toBe(pairs[i]!.requestId);
      expect(await res.json()).toEqual({ data: pairs[i]!.userId });
    }
    const byRequest = new Map(pairs.map((p) => [p.requestId, p.userId]));
    const lines = logs.lines().filter((l) => l.event === "inner" || l.event === "api.request");
    expect(lines).toHaveLength(60);
    for (const line of lines) {
      expect(line.userId).toBe(byRequest.get(line.requestId as string));
      if (line.event === "inner") expect(line.seen).toBe(line.userId);
    }
  });
});

it("checks browser Origin on writes without a body schema", async () => {
  const handle = vi.fn(async () => ({ data: true }));
  const handler = apiHandler({ route: "/r", auth: true, handle });
  requireAuthMock.mockResolvedValue(principal());
  const rejected = await apiRequest(handler, "/r", { method: "DELETE" });
  expect(rejected.status).toBe(403);
  expect(handle).not.toHaveBeenCalled();

  const accepted = await apiRequest(handler, "/r", {
    method: "DELETE",
    headers: { origin: "http://localhost:3000" },
  });
  expect(accepted.status).toBe(200);
  expect(handle).toHaveBeenCalledOnce();
});

describe("expected session account", () => {
  it("checks again after the read-only check and discards a different account's cookie", async () => {
    requireAuthMock
      .mockResolvedValueOnce(principal())
      .mockImplementationOnce(async (_, options) => {
        options?.responseHeaders?.append("set-cookie", "session=other");
        return principal("other");
      });
    const handle = vi.fn(async () => ({ data: true }));
    const handler = apiHandler({ route: "/test", auth: true, handle });
    const response = await apiRequest(handler, "/test", {
      headers: { "x-expected-user-id": USER_ID },
    });
    expect(requireAuthMock).toHaveBeenNthCalledWith(1, expect.any(Headers), { readOnly: true });
    expect(response.status).toBe(401);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(handle).not.toHaveBeenCalled();
  });

  it("checks again on cookie renewal and discards a different account's cookie", async () => {
    requireAuthMock
      .mockResolvedValueOnce({ ...principal(), needsRefresh: true })
      .mockImplementationOnce(async (_, options) => {
        options?.responseHeaders?.append("set-cookie", "session=other");
        return principal("other");
      });
    const handle = vi.fn(async () => ({ data: true }));
    const handler = apiHandler({ route: "/test", auth: true, handle });
    const response = await apiRequest(handler, "/test", {
      headers: { cookie: "session=test", "x-expected-user-id": USER_ID },
    });
    expect(requireAuthMock).toHaveBeenNthCalledWith(1, expect.any(Headers), {
      readOnly: true,
      deferRefresh: true,
    });
    expect(response.status).toBe(401);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(handle).not.toHaveBeenCalled();
  });

  it("reads the session once without an expected account", async () => {
    requireAuthMock.mockResolvedValue(principal());
    const handler = apiHandler({
      route: "/test",
      auth: true,
      handle: async () => ({ data: true }),
    });
    expect((await apiRequest(handler, "/test")).status).toBe(200);
    expect(requireAuthMock).toHaveBeenCalledTimes(1);
  });
});
