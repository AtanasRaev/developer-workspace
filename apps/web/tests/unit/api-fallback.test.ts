import { ERROR_MESSAGES } from "@devws/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAuth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { requireAuth, requireWorkspaceMember } from "@/modules/workspaces/authorization";
import { apiRequest } from "../setup/api-request";
import { type CapturedLogs, captureLogs } from "../setup/logs";

// Each of these mocks must not be called by a rejected route or method.
vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getAuth: vi.fn() }));
vi.mock("@/modules/workspaces/authorization", () => ({
  requireAuth: vi.fn(),
  requireWorkspaceMember: vi.fn(),
  requireWorkspaceRole: vi.fn(),
}));
vi.mock("@/modules/workspaces/queries", () => ({
  listWorkspacesForUser: vi.fn(),
  getWorkspaceDetail: vi.fn(),
}));
vi.mock("@/modules/identity/me", () => ({ getMe: vi.fn() }));
vi.mock("@/lib/readiness", () => ({ checkReadiness: vi.fn() }));

const REQUEST_ID = "01890000-0000-7000-8000-0000000000c1";
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const COOKIE = "better-auth.session_token=SECRET-COOKIE-VALUE";

let logs: CapturedLogs;
beforeEach(() => {
  logs = captureLogs();
  vi.clearAllMocks();
});
afterEach(() => {
  logs.restore();
});

async function expectNoWork(): Promise<void> {
  const { getMe } = await import("@/modules/identity/me");
  const { listWorkspacesForUser, getWorkspaceDetail } =
    await import("@/modules/workspaces/queries");
  const { checkReadiness } = await import("@/lib/readiness");
  for (const fn of [
    getDb,
    getAuth,
    requireAuth,
    requireWorkspaceMember,
    getMe,
    listWorkspacesForUser,
    getWorkspaceDetail,
    checkReadiness,
  ]) {
    expect(vi.mocked(fn)).not.toHaveBeenCalled();
  }
}

async function expectEnvelope(res: Response, status: number, code: string): Promise<void> {
  expect(res.status).toBe(status);
  expect(res.headers.get("cache-control")).toBe("no-store");
  const requestId = res.headers.get("x-request-id");
  expect(requestId).toMatch(UUID_V7);
  const text = await res.text();
  expect(text).not.toContain("SECRET");
  expect(JSON.parse(text)).toEqual({
    error: { code, message: ERROR_MESSAGES[code as keyof typeof ERROR_MESSAGES], requestId },
  });
}

const ROUTES = [
  ["@/app/api/v1/health/route", "/health", "/api/v1/health"],
  ["@/app/api/v1/ready/route", "/ready", "/api/v1/ready"],
  ["@/app/api/v1/me/route", "/me", "/api/v1/me"],
  ["@/app/api/v1/workspaces/route", "/workspaces", "/api/v1/workspaces"],
  [
    "@/app/api/v1/workspaces/[id]/route",
    "/workspaces/01890000-0000-7000-8000-0000000000d1",
    "/api/v1/workspaces/[id]",
  ],
  [
    "@/app/api/v1/workspaces/[id]/members/route",
    "/workspaces/01890000-0000-7000-8000-0000000000d1/members",
    "/api/v1/workspaces/[id]/members",
  ],
  ["@/app/api/v1/openapi.json/route", "/openapi.json", "/api/v1/openapi.json"],
] as const;

const supportsNameChange = (route: string) =>
  route === "/api/v1/me" || route === "/api/v1/workspaces/[id]";

const WRONG_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;

describe("wrong methods on /api/v1 routes", () => {
  it.each(
    ROUTES.flatMap(([mod, path, route]) =>
      WRONG_METHODS.filter(
        (method) =>
          !(path === "/workspaces" && method === "POST") &&
          !(supportsNameChange(route) && method === "PATCH") &&
          !(
            route === "/api/v1/workspaces/[id]/members" &&
            (method === "DELETE" || method === "PATCH")
          ),
      ).map((method) => [mod, path, route, method]),
    ),
  )("%s %s: %s %s gives 405 without session or database work", async (mod, path, route, method) => {
    const routeModule = (await import(/* @vite-ignore */ mod)) as Record<
      string,
      (request: Request) => Promise<Response>
    >;
    const handler = routeModule[method];
    expect(handler).toBeTypeOf("function");
    const res = await apiRequest(handler!, path, { method, cookie: COOKIE });
    expect(res.headers.get("allow")).toBe(
      path === "/workspaces"
        ? "GET, HEAD, OPTIONS, POST"
        : route === "/api/v1/workspaces/[id]/members"
          ? "GET, HEAD, OPTIONS, PATCH, DELETE"
          : supportsNameChange(route)
            ? "GET, HEAD, OPTIONS, PATCH"
            : "GET, HEAD, OPTIONS",
    );
    await expectEnvelope(res, 405, "METHOD_NOT_ALLOWED");
    await expectNoWork();
    const lines = logs.lines().filter((line) => line.event === "api.request");
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ method, route, status: 405 });
    expect(lines[0]).not.toHaveProperty("userId");
    expect(logs.text()).not.toContain("SECRET");
  });
});

describe("OPTIONS on /api/v1 routes", () => {
  it.each(ROUTES)(
    "%s %s: OPTIONS gives 204 with the supported methods",
    async (mod, path, route) => {
      const routeModule = (await import(/* @vite-ignore */ mod)) as Record<
        string,
        (request: Request) => Promise<Response>
      >;
      const handler = routeModule.OPTIONS;
      expect(handler).toBeTypeOf("function");
      const res = await apiRequest(handler!, path, { method: "OPTIONS", cookie: COOKIE });
      expect(res.status).toBe(204);
      // The automatic answer of Next.js would list POST, PUT, PATCH and DELETE too.
      expect(res.headers.get("allow")).toBe(
        path === "/workspaces"
          ? "GET, HEAD, OPTIONS, POST"
          : route === "/api/v1/workspaces/[id]/members"
            ? "GET, HEAD, OPTIONS, PATCH, DELETE"
            : supportsNameChange(route)
              ? "GET, HEAD, OPTIONS, PATCH"
              : "GET, HEAD, OPTIONS",
      );
      expect(res.headers.get("x-request-id")).toMatch(UUID_V7);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(await res.text()).toBe("");
      await expectNoWork();
      const lines = logs.lines().filter((line) => line.event === "api.request");
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ method: "OPTIONS", route, status: 204 });
    },
  );
});

describe("fallbacks on manual link item routes", () => {
  it("reports only OPTIONS, PATCH and DELETE without session or database work", async () => {
    const { GET, OPTIONS } =
      await import("@/app/api/v1/workspaces/[id]/projects/[projectId]/repository-links/[linkId]/route");
    const path = "/workspaces/one/projects/two/repository-links/three";
    const rejected = await apiRequest(GET, path, { cookie: COOKIE });
    expect(rejected.headers.get("allow")).toBe("OPTIONS, PATCH, DELETE");
    await expectEnvelope(rejected, 405, "METHOD_NOT_ALLOWED");
    const options = await apiRequest(OPTIONS, path, { method: "OPTIONS", cookie: COOKIE });
    expect(options.status).toBe(204);
    expect(options.headers.get("allow")).toBe("OPTIONS, PATCH, DELETE");
    expect(options.headers.get("cache-control")).toBe("no-store");
    await expectNoWork();
  });
});

describe("unknown /api/v1 paths", () => {
  const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;

  it.each(METHODS)("%s gives 404 NOT_FOUND without session or database work", async (method) => {
    const routeModule = (await import("@/app/api/v1/[[...path]]/route")) as Record<
      string,
      (request: Request) => Promise<Response>
    >;
    const handler = routeModule[method];
    expect(handler).toBeTypeOf("function");
    const res = await apiRequest(handler!, "/unknown/SECRET-PATH?token=SECRET", {
      method,
      cookie: COOKIE,
    });
    expect(res.headers.get("allow")).toBeNull();
    await expectEnvelope(res, 404, "NOT_FOUND");
    await expectNoWork();
    const lines = logs.lines().filter((line) => line.event === "api.request");
    expect(lines).toHaveLength(1);
    // The fixed route pattern is logged, never the requested path.
    expect(lines[0]).toMatchObject({ method, route: "/api/v1/[[...path]]", status: 404 });
    expect(logs.text()).not.toContain("SECRET");
  });

  it("exports a handler for each method that Next.js calls", async () => {
    const routeModule = (await import("@/app/api/v1/[[...path]]/route")) as Record<string, unknown>;
    expect(Object.keys(routeModule).sort()).toEqual([...METHODS].sort());
  });

  it("uses a valid incoming x-request-id", async () => {
    const { GET } = await import("@/app/api/v1/[[...path]]/route");
    const res = await apiRequest(GET, "/nothing", {
      headers: { "x-request-id": REQUEST_ID.toUpperCase() },
    });
    expect(res.headers.get("x-request-id")).toBe(REQUEST_ID);
    expect((await res.json()).error.requestId).toBe(REQUEST_ID);
  });
});
