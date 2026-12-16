import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { type Auth, CLIENT_IP_HEADER, createAuth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getAuthEnv } from "@/lib/env/server";
import { authRequest, sessionCookie } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();
const EMAIL = "owner@example.com";
const PASSWORD = "correct-horse-battery-staple";

/** All request headers that can carry a client IP. A client can set each of them. */
function withoutHeader(headers: Record<string, string>, name: string): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([key]) => key !== name));
}

function spoofedHeaders(i: number): Record<string, string> {
  const ip = `198.18.0.${i}`;
  return {
    "x-forwarded-for": ip,
    "x-real-ip": ip,
    "x-vercel-forwarded-for": ip,
    "x-client-ip": ip,
    "cf-connecting-ip": ip,
    "true-client-ip": ip,
    "fastly-client-ip": ip,
    forwarded: `for=${ip}`,
    [CLIENT_IP_HEADER]: ip,
  };
}

function wrongSignIn(auth: Auth, headers: Record<string, string>, ip: string | null = null) {
  return authRequest("/sign-in/email", {
    body: { email: EMAIL, password: "wrong-password-0000000" },
    ip,
    headers,
    auth,
  });
}

async function rateLimitKeys(): Promise<string[]> {
  const rows = await db.rateLimit.findMany({ orderBy: { key: "asc" } });
  return rows.map((row) => row.key);
}

beforeEach(async () => {
  await resetTestDatabase(db);
  const res = await authRequest("/sign-up/email", {
    body: { email: EMAIL, password: PASSWORD, name: "Owner" },
    ip: "192.0.2.250",
  });
  expect(res.status).toBe(200);
  await db.rateLimit.deleteMany();
  await db.session.deleteMany();
});

afterAll(async () => {
  await db.$disconnect();
});

describe("AUTH_TRUSTED_PROXY=none", () => {
  const auth = createAuth({ ...getAuthEnv(), AUTH_TRUSTED_PROXY: "none" }, db);

  it("ignores rotating client IP headers: the 6th failed sign-in gets 429", async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= 6; i++) {
      statuses.push((await wrongSignIn(auth, spoofedHeaders(i))).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    // One shared counter. In production Better Auth uses the key "no-trusted-ip" in place of
    // "127.0.0.1" (checked against `next start`, see docs/security.md).
    expect(await rateLimitKeys()).toEqual(["127.0.0.1|/sign-in/email"]);
  });

  it("does not store a client IP header value in the session", async () => {
    const res = await authRequest("/sign-in/email", {
      body: { email: EMAIL, password: PASSWORD },
      ip: null,
      headers: spoofedHeaders(7),
      auth,
    });
    expect(res.status).toBe(200);
    expect(sessionCookie(res)).toBeDefined();
    const sessions = await db.session.findMany({ select: { ipAddress: true } });
    expect(sessions).toEqual([{ ipAddress: "127.0.0.1" }]);
  });
});

describe("AUTH_TRUSTED_PROXY=vercel", () => {
  const auth = createAuth({ ...getAuthEnv(), AUTH_TRUSTED_PROXY: "vercel" }, db);

  it("uses one counter for each X-Forwarded-For value", async () => {
    for (let i = 0; i < 5; i++) {
      expect((await wrongSignIn(auth, {}, "203.0.113.70")).status).toBe(401);
    }
    expect((await wrongSignIn(auth, {}, "203.0.113.70")).status).toBe(429);
    expect((await wrongSignIn(auth, {}, "203.0.113.71")).status).toBe(401);
    expect(await rateLimitKeys()).toEqual([
      "203.0.113.70|/sign-in/email",
      "203.0.113.71|/sign-in/email",
    ]);
  });

  it("ignores all other client IP headers, also the internal header", async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= 6; i++) {
      const others = withoutHeader(spoofedHeaders(i), "x-forwarded-for");
      statuses.push((await wrongSignIn(auth, others, "203.0.113.72")).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    expect(await rateLimitKeys()).toEqual(["203.0.113.72|/sign-in/email"]);
  });

  it("uses the shared counter when X-Forwarded-For is missing", async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= 6; i++) {
      const others = withoutHeader(spoofedHeaders(i), "x-forwarded-for");
      statuses.push((await wrongSignIn(auth, others, null)).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    expect(await rateLimitKeys()).toEqual(["127.0.0.1|/sign-in/email"]);
  });

  it("stores the X-Forwarded-For value in the session", async () => {
    const res = await authRequest("/sign-in/email", {
      body: { email: EMAIL, password: PASSWORD },
      ip: "203.0.113.73",
      headers: { [CLIENT_IP_HEADER]: "198.18.0.99" },
      auth,
    });
    expect(res.status).toBe(200);
    const sessions = await db.session.findMany({ select: { ipAddress: true } });
    expect(sessions).toEqual([{ ipAddress: "203.0.113.73" }]);
  });
});

describe("TRUSTED_PROXY_HOPS=2", () => {
  const auth = createAuth(
    { ...getAuthEnv(), AUTH_TRUSTED_PROXY: "none", TRUSTED_PROXY_HOPS: 2 },
    db,
  );

  it("counts failed sign-ins for the second address from the right", async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= 6; i++) {
      statuses.push(
        (await wrongSignIn(auth, spoofedHeaders(i), `198.18.0.${i}, 203.0.113.74, 192.0.2.1`))
          .status,
      );
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    expect((await wrongSignIn(auth, {}, "203.0.113.75, 192.0.2.1")).status).toBe(401);
    expect(await rateLimitKeys()).toEqual([
      "203.0.113.74|/sign-in/email",
      "203.0.113.75|/sign-in/email",
    ]);
  });

  it("stores the same selected address in the session", async () => {
    const res = await authRequest("/sign-in/email", {
      body: { email: EMAIL, password: PASSWORD },
      ip: "198.18.0.1, 203.0.113.76, 192.0.2.1",
      headers: { [CLIENT_IP_HEADER]: "198.18.0.2" },
      auth,
    });
    expect(res.status).toBe(200);
    const sessions = await db.session.findMany({ select: { ipAddress: true } });
    expect(sessions).toEqual([{ ipAddress: "203.0.113.76" }]);
  });
});
