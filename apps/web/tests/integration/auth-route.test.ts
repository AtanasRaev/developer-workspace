import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET, POST } from "@/app/api/auth/[...all]/route";
import type { PrismaClient } from "@/generated/prisma/client";
import { type Auth, createAuth, getAuth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { MISSING_FORWARDED_FOR } from "@/lib/forwarded-for";
import { getAuthEnv } from "@/lib/env/server";
import { BASE_URL } from "../setup/auth-request";
import { type CapturedLogs, captureLogs } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, PASSWORD } from "../setup/users";

const db = getDb();
const REQUEST_ID = "01890000-0000-7000-8000-0000000000c1";
const globalForAuth = globalThis as typeof globalThis & { auth?: Auth };

let logs: CapturedLogs;
let ipCounter = 0;

beforeEach(async () => {
  await resetTestDatabase(db);
  logs = captureLogs();
});

afterEach(() => {
  logs.restore();
});

afterAll(async () => {
  await db.$disconnect();
});

function routeRequest(
  path: string,
  options: { method?: "GET" | "POST"; body?: unknown; headers?: Record<string, string> } = {},
): Request {
  ipCounter++;
  const headers = new Headers(options.headers);
  headers.set("content-type", "application/json");
  headers.set("x-forwarded-for", `198.51.100.${(ipCounter % 250) + 1}`);
  return new Request(`${BASE_URL}/api/auth${path}`, {
    method: options.method ?? "POST",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
}

describe("/api/auth request context", () => {
  it("echoes a valid x-request-id in lowercase and uses it in the auth log lines", async () => {
    await createSignedInUser(db, "owner@example.com");
    const res = await POST(
      routeRequest("/sign-in/email", {
        body: { email: "owner@example.com", password: `${PASSWORD}-wrong` },
        headers: { "x-request-id": REQUEST_ID.toUpperCase() },
      }),
    );
    expect(res.status).toBe(401);
    expect(res.headers.get("x-request-id")).toBe(REQUEST_ID);
    expect(await res.json()).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
    expect(res.headers.get("cache-control")).toBeNull();

    const lines = logs.lines().filter((line) => line.component === "better-auth");
    expect(lines.map((line) => line.msg)).toEqual(
      expect.arrayContaining(["Invalid password", "API error 401"]),
    );
    expect(lines.every((line) => line.requestId === REQUEST_ID)).toBe(true);
  });

  it("replaces an invalid x-request-id with a new UUIDv7", async () => {
    const res = await GET(
      routeRequest("/get-session", { method: "GET", headers: { "x-request-id": "not-a-uuid" } }),
    );
    expect(res.status).toBe(200);
    const id = res.headers.get("x-request-id");
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(logs.text()).not.toContain("not-a-uuid");
  });

  it("keeps the 404 body for an unknown path and adds x-request-id", async () => {
    const res = await POST(routeRequest("/unknown-path"));
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not Found");
    expect(res.headers.get("x-request-id")).toBeTruthy();
    expect(await db.rateLimit.count()).toBe(0);
  });

  it("rejects a missing proxy header even when Next.js supplies the peer address", async () => {
    const original = getAuth();
    globalForAuth.auth = createAuth(
      { ...getAuthEnv(), AUTH_TRUSTED_PROXY: "none", TRUSTED_PROXY_HOPS: 1 },
      db,
    );
    try {
      const res = await GET(routeRequest("/get-session", { method: "GET" }), {
        params: Promise.resolve({ all: [MISSING_FORWARDED_FOR, "get-session"] }),
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ message: "Bad request." });
      expect(await db.rateLimit.count()).toBe(0);
    } finally {
      globalForAuth.auth = original;
    }
  });

  it("keeps the generic 500 body", async () => {
    const fail = () => Promise.reject(new Error("simulated failure owner@example.com"));
    const failingDb = new Proxy(db, {
      get(target, property, receiver) {
        return property === "user"
          ? new Proxy({}, { get: () => fail })
          : Reflect.get(target, property, receiver);
      },
    }) as PrismaClient;
    const original = getAuth();
    globalForAuth.auth = createAuth(getAuthEnv(), failingDb);
    try {
      const res = await POST(
        routeRequest("/sign-in/email", {
          body: { email: "owner@example.com", password: PASSWORD },
          headers: { "x-request-id": REQUEST_ID },
        }),
      );
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({
        code: "INTERNAL_SERVER_ERROR",
        message: "Internal server error.",
      });
      expect(res.headers.get("x-request-id")).toBe(REQUEST_ID);
      expect(logs.text()).not.toContain("owner@example.com");
      expect(logs.text()).not.toContain("simulated failure");
    } finally {
      globalForAuth.auth = original;
    }
  });
});
