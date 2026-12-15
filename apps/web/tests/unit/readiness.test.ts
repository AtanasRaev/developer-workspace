import { afterEach, describe, expect, it, vi } from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { checkReadiness, READINESS_TIMEOUT_MS } from "@/lib/readiness";
import { captureLogs } from "../setup/logs";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

function fakeDb(query: () => Promise<unknown>): Pick<PrismaClient, "$queryRaw"> {
  return { $queryRaw: vi.fn(query) } as unknown as Pick<PrismaClient, "$queryRaw">;
}

describe("checkReadiness", () => {
  it("has a 2 s default timeout", () => {
    expect(READINESS_TIMEOUT_MS).toBe(2_000);
  });

  it("returns true when the session uses UTC", async () => {
    const logs = captureLogs();
    await expect(checkReadiness(fakeDb(async () => [{ utc: true }]))).resolves.toBe(true);
    expect(logs.lines()).toEqual([]);
  });

  it("returns false on an error and logs no connection details", async () => {
    const logs = captureLogs();
    const error = Object.assign(
      new Error("connect ECONNREFUSED postgresql://user:pw@db.example.internal:5432/x"),
      { code: "ECONNREFUSED" },
    );
    await expect(checkReadiness(fakeDb(() => Promise.reject(error)))).resolves.toBe(false);
    const text = logs.text();
    expect(text).not.toContain("db.example.internal");
    expect(text).not.toContain("user:pw");
    expect(logs.lines()).toEqual([
      expect.objectContaining({
        level: "error",
        event: "readiness_failed",
        error: { name: "Error", code: "ECONNREFUSED" },
      }),
    ]);
  });

  it("returns false after the timeout when the query never ends, and clears its timer", async () => {
    const logs = captureLogs();
    const start = performance.now();
    const result = await checkReadiness(
      fakeDb(() => new Promise(() => {})),
      50,
    );
    expect(result).toBe(false);
    expect(performance.now() - start).toBeLessThan(500);
    expect(logs.lines()[0]).toMatchObject({ error: { name: "ReadinessTimeout" } });
  });

  it("leaves no timer after success", async () => {
    vi.useFakeTimers();
    captureLogs();
    await checkReadiness(fakeDb(async () => [{ utc: true }]));
    expect(vi.getTimerCount()).toBe(0);
  });
});
