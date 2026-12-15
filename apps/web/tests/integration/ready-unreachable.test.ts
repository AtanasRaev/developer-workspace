import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { ERROR_MESSAGES } from "@devws/contracts";
import { captureLogs } from "../setup/logs";
import { apiRequest } from "../setup/api-request";

// A real database client for an address that refuses the connection. The values are synthetic.
const UNREACHABLE = {
  user: "ready_user",
  password: "ready-secret-pw",
  host: "127.0.0.1",
  port: "1",
  database: "unreachable_test",
};

vi.mock("@/lib/db", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/db")>();
  const { PrismaClient } = await import("@/generated/prisma/client");
  const { PrismaPg } = await import("@prisma/adapter-pg");
  const { user, password, host, port, database } = UNREACHABLE;
  const client = new PrismaClient({
    adapter: new PrismaPg(
      original.poolConfig(`postgresql://${user}:${password}@${host}:${port}/${database}`),
    ),
  });
  return { ...original, getDb: () => client };
});

const { GET } = await import("@/app/api/v1/ready/route");
const { getDb } = await import("@/lib/db");

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await getDb().$disconnect();
});

describe("GET /api/v1/ready with an unreachable database", () => {
  it("returns 503 SERVICE_UNAVAILABLE without connection details", async () => {
    const logs = captureLogs();
    const start = performance.now();
    const res = await apiRequest(GET, "/ready");
    const elapsed = performance.now() - start;
    // Read the captured output before restore(): restore() also clears it.
    const logText = logs.text();
    const lines = logs.lines();
    logs.restore();

    expect(res.status).toBe(503);
    expect(elapsed).toBeLessThan(2_500);
    const requestId = res.headers.get("x-request-id");
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({
      error: {
        code: "SERVICE_UNAVAILABLE",
        message: ERROR_MESSAGES.SERVICE_UNAVAILABLE,
        requestId,
      },
    });

    expect(logText).toContain("readiness_failed");
    const output = `${text}\n${logText}`;
    for (const value of [
      UNREACHABLE.user,
      UNREACHABLE.password,
      UNREACHABLE.host,
      UNREACHABLE.database,
      "postgresql://",
      "\n    at ",
    ]) {
      expect(output).not.toContain(value);
    }
    expect(text).not.toContain("ECONNREFUSED");

    expect(lines.map((line) => line.event)).toEqual(["readiness_failed", "api.request"]);
    expect(lines.every((line) => line.requestId === requestId)).toBe(true);
    expect(lines[1]).toMatchObject({ route: "/api/v1/ready", status: 503 });
  });
});
