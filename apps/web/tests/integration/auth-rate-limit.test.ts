import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db";
import { authRequest } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();
const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const EMAIL = "owner@example.com";
const PASSWORD = "correct-horse-battery-staple";

async function signUpOwner(): Promise<void> {
  const res = await authRequest("/sign-up/email", {
    body: { email: EMAIL, password: PASSWORD, name: "Owner" },
    ip: "192.0.2.250",
  });
  expect(res.status).toBe(200);
}

function wrongSignIn(ip: string | null, headers?: Record<string, string>) {
  return authRequest("/sign-in/email", {
    body: { email: EMAIL, password: "wrong-password-0000000" },
    ip,
    headers,
  });
}

function expectRetryAfter(res: Response, window = 60): void {
  const retryAfter = Number(res.headers.get("X-Retry-After"));
  expect(Number.isInteger(retryAfter)).toBe(true);
  expect(retryAfter).toBeGreaterThanOrEqual(1);
  expect(retryAfter).toBeLessThanOrEqual(window);
}

async function statuses(responses: Promise<Response>[]): Promise<number[]> {
  return (await Promise.all(responses)).map((res) => res.status);
}

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

describe("sign-in rate limit (5 per 60 s per IP)", () => {
  it("allows 5 requests, then returns 429 with X-Retry-After", async () => {
    await signUpOwner();
    for (let i = 0; i < 5; i++) {
      expect((await wrongSignIn("203.0.113.10")).status).toBe(401);
    }
    const limited = await wrongSignIn("203.0.113.10");
    expect(limited.status).toBe(429);
    expectRetryAfter(limited);

    // Another IP has its own counter.
    expect((await wrongSignIn("203.0.113.11")).status).toBe(401);
  });

  it("counts successful requests too", async () => {
    await signUpOwner();
    for (let i = 0; i < 5; i++) {
      const res = await authRequest("/sign-in/email", {
        body: { email: EMAIL, password: PASSWORD },
        ip: "203.0.113.12",
      });
      expect(res.status).toBe(200);
    }
    const res = await authRequest("/sign-in/email", {
      body: { email: EMAIL, password: PASSWORD },
      ip: "203.0.113.12",
    });
    expect(res.status).toBe(429);
  });

  it("allows requests again after the window", async () => {
    await signUpOwner();
    for (let i = 0; i < 5; i++) {
      expect((await wrongSignIn("203.0.113.13")).status).toBe(401);
    }
    expect((await wrongSignIn("203.0.113.13")).status).toBe(429);

    await db.rateLimit.updateMany({
      where: { key: "203.0.113.13|/sign-in/email" },
      data: { lastRequest: { decrement: 61_000 } },
    });
    expect((await wrongSignIn("203.0.113.13")).status).toBe(401);
    const row = await db.rateLimit.findUniqueOrThrow({
      where: { key: "203.0.113.13|/sign-in/email" },
    });
    expect(row.count).toBe(1);
  });

  it("stores one row per IP and path with a UUIDv7 id", async () => {
    await signUpOwner();
    await wrongSignIn("203.0.113.14");
    await wrongSignIn("203.0.113.14");
    const rows = await db.rateLimit.findMany({ where: { key: { startsWith: "203.0.113.14|" } } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: "203.0.113.14|/sign-in/email", count: 2 });
    expect(rows[0]!.id).toMatch(UUIDV7);
    expect(Math.abs(Number(rows[0]!.lastRequest) - Date.now())).toBeLessThan(60_000);
  });

  // Better Auth 1.7.25 trusts only a single-value X-Forwarded-For header (no trustedProxies).
  // A multi-value header gives no client IP. In development and test, Better Auth then uses
  // 127.0.0.1. In production it uses one shared "no-trusted-ip" bucket per path.
  it("uses one shared bucket for multi-value X-Forwarded-For headers", async () => {
    await signUpOwner();
    for (let i = 0; i < 5; i++) {
      const ip = `198.51.100.${i + 1}, 10.0.0.1`;
      expect((await wrongSignIn(ip)).status).toBe(401);
    }
    expect((await wrongSignIn("198.51.100.99, 10.0.0.2")).status).toBe(429);
    // A request without the header uses the same fallback bucket.
    expect((await wrongSignIn(null)).status).toBe(429);
    const row = await db.rateLimit.findUniqueOrThrow({
      where: { key: "127.0.0.1|/sign-in/email" },
    });
    expect(row.count).toBe(5);
  });
});

describe("sign-up rate limit (3 per 60 s per IP)", () => {
  it("counts rejected (not allowed) emails", async () => {
    for (let i = 0; i < 3; i++) {
      const res = await authRequest("/sign-up/email", {
        body: { email: `stranger${i}@example.com`, password: PASSWORD, name: "Stranger" },
        ip: "203.0.113.20",
      });
      expect(res.status).toBe(403);
    }
    const res = await authRequest("/sign-up/email", {
      body: { email: EMAIL, password: PASSWORD, name: "Owner" },
      ip: "203.0.113.20",
    });
    expect(res.status).toBe(429);
    expectRetryAfter(res);
    expect(await db.user.count()).toBe(0);
  });
});

describe("default rate limit (30 per 60 s per IP)", () => {
  it("limits get-session after 30 requests", async () => {
    for (let i = 0; i < 30; i++) {
      const res = await authRequest("/get-session", { method: "GET", ip: "203.0.113.30" });
      expect(res.status).toBe(200);
    }
    const res = await authRequest("/get-session", { method: "GET", ip: "203.0.113.30" });
    expect(res.status).toBe(429);
    expectRetryAfter(res);
  });
});

describe("concurrent requests", () => {
  it("allows exactly 5 of 20 concurrent sign-ins from one IP (5 rounds)", async () => {
    await signUpOwner();
    for (let round = 1; round <= 5; round++) {
      await db.rateLimit.deleteMany();
      const results = await statuses(Array.from({ length: 20 }, () => wrongSignIn("203.0.113.40")));
      const counts = { 401: 0, 429: 0, other: 0 };
      for (const status of results) {
        if (status === 401 || status === 429) counts[status]++;
        else counts.other++;
      }
      expect({ round, ...counts }).toEqual({ round, 401: 5, 429: 15, other: 0 });
      const row = await db.rateLimit.findUniqueOrThrow({
        where: { key: "203.0.113.40|/sign-in/email" },
      });
      expect(row.count).toBe(5);
    }
  });
});
