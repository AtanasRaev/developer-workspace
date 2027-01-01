import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { type CapturedLogs, captureLogs } from "../setup/logs";

const SECRET_URL = "postgresql://dbuser:dbpassword@db-host.invalid:5432/app_db";

vi.mock("@/lib/db", () => ({
  getDb: vi.fn(() => {
    throw new Error(`Cannot connect to ${SECRET_URL}`);
  }),
}));
const getDbMock = vi.mocked(getDb);

let logs: CapturedLogs;
beforeEach(() => {
  logs = captureLogs();
  getDbMock.mockClear();
});
afterEach(() => {
  logs.restore();
  vi.unstubAllEnvs();
});

describe("GET /api/v1/health", () => {
  it("returns 200 without the database or environment", async () => {
    vi.stubEnv("DATABASE_URL", "");
    vi.stubEnv("BETTER_AUTH_SECRET", "");
    const { GET } = await import("@/app/api/v1/health/route");
    const res = await apiRequest(GET, "/health");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { status: "ok" } });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(getDbMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/ready", () => {
  it("returns a generic 503 when the database client cannot be created", async () => {
    const { GET } = await import("@/app/api/v1/ready/route");
    const res = await apiRequest(GET, "/ready");
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body).toEqual({
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: expect.any(String),
        requestId: res.headers.get("x-request-id"),
      },
    });
    const output = JSON.stringify(body) + logs.text();
    for (const fragment of ["db-host", "dbuser", "dbpassword", "5432", "Cannot connect"]) {
      expect(output).not.toContain(fragment);
    }
    expect(logs.lines().some((line) => line.event === "readiness_failed")).toBe(true);
  });
});

describe("route modules", () => {
  const routes = [
    "@/app/api/v1/connection-status/route",
    "@/app/api/v1/workspaces/[id]/github-activity/route",
    "@/app/api/v1/health/route",
    "@/app/api/v1/ready/route",
    "@/app/api/v1/me/route",
    "@/app/api/v1/workspaces/route",
    "@/app/api/v1/workspaces/[id]/route",
    "@/app/api/v1/openapi.json/route",
  ];

  it.each(routes)("%s exports GET, OPTIONS and the 405 handlers only", async (path) => {
    const routeModule = (await import(/* @vite-ignore */ path)) as Record<string, unknown>;
    expect(Object.keys(routeModule).sort()).toEqual([
      "DELETE",
      "GET",
      "OPTIONS",
      "PATCH",
      "POST",
      "PUT",
    ]);
    for (const handler of Object.values(routeModule)) {
      expect(typeof handler).toBe("function");
    }
  });
});

describe("GET /api/v1/openapi.json", () => {
  it.each([
    ["http://localhost:3000", "better-auth.session_token"],
    ["https://workspace.example.invalid", "__Host-better-auth.session_token"],
  ])("returns the OpenAPI document with the session cookie name for %s", async (origin, name) => {
    vi.stubEnv("BETTER_AUTH_URL", origin);
    vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));
    vi.resetModules();
    const { GET } = await import("@/app/api/v1/openapi.json/route");
    const res = await apiRequest(GET, "/openapi.json");
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.openapi).toBe("3.1.0");
    expect(body.components.schemas.PatchInvoiceInput.oneOf).toContainEqual(
      expect.objectContaining({
        minProperties: 2,
        properties: expect.objectContaining({ lines: expect.anything() }),
      }),
    );
    expect(Object.keys(body.paths)).toContain("/api/v1/workspaces/{id}");
    expect(body.components.securitySchemes.sessionCookie).toMatchObject({
      type: "apiKey",
      in: "cookie",
      name,
    });
    expect(res.headers.get("x-request-id")).toBeTruthy();
  });
});
