import { randomBytes } from "node:crypto";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { NodeNextRequest } from "next/dist/server/base-http/node";
import { NextRequestAdapter } from "next/dist/server/web/spec-extension/adapters/next-request";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { type Auth, CLIENT_IP_HEADER, createAuth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getAuthEnv } from "@/lib/env/server";
import { authRequest, PASSWORD, sessionCookie, verifyCapturedEmail } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();
const EMAIL = "owner@example.com";
const SECOND_EMAIL = "second@example.com";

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

function wrongSignIn(
  auth: Auth,
  headers: Record<string, string>,
  ip: string | null = null,
  email = EMAIL,
) {
  return authRequest("/sign-in/email", {
    body: { email, password: randomBytes(24).toString("base64url") },
    ip,
    headers,
    auth,
  });
}

function signInSecond(auth: Auth, ip: string) {
  return authRequest("/sign-in/email", {
    auth,
    ip,
    body: { email: SECOND_EMAIL, password: PASSWORD },
  });
}

async function signInWithRepeatedForwarding(auth: Auth): Promise<number> {
  const body = JSON.stringify({ email: EMAIL, password: PASSWORD });
  let handled = false;
  const server = createServer(async (incoming, outgoing) => {
    try {
      expect(incoming.headersDistinct["x-forwarded-for"]).toEqual(["203.0.113.76", "192.0.2.1"]);
      const next = new NodeNextRequest(incoming);
      const converted = NextRequestAdapter.fromNodeNextRequest(next, new AbortController().signal);
      expect(converted.headers.get("x-forwarded-for")).toBe("203.0.113.76, 192.0.2.1");
      const response = await auth.handler(converted);
      handled = true;
      outgoing.writeHead(response.status).end();
    } catch (error) {
      outgoing.destroy(error instanceof Error ? error : undefined);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const status = await new Promise<number>((resolve, reject) => {
      const httpRequest = request(
        {
          host: "127.0.0.1",
          port: (server.address() as AddressInfo).port,
          path: "/api/auth/sign-in/email",
          method: "POST",
          headers: [
            "Host",
            "localhost:3000",
            "Content-Type",
            "application/json",
            "Content-Length",
            String(Buffer.byteLength(body)),
            "X-Forwarded-For",
            "203.0.113.76",
            "X-Forwarded-For",
            "192.0.2.1",
          ],
        },
        (response) => {
          response.resume();
          resolve(response.statusCode!);
        },
      );
      httpRequest.on("error", reject);
      httpRequest.end(body);
    });
    expect(handled).toBe(true);
    return status;
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

async function rateLimitKeys(): Promise<string[]> {
  const rows = await db.rateLimit.findMany({ orderBy: { key: "asc" } });
  return rows.map((row) => row.key);
}

beforeEach(async () => {
  await resetTestDatabase(db);
  for (const [email, name] of [
    [EMAIL, "Owner"],
    [SECOND_EMAIL, "Second"],
  ] as const) {
    const res = await authRequest("/sign-up/email", {
      body: { email, password: PASSWORD, name },
      ip: "192.0.2.250",
    });
    expect(res.status).toBe(200);
    await verifyCapturedEmail(email);
  }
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
      const email = i % 2 === 0 ? EMAIL.toUpperCase() : EMAIL;
      statuses.push((await wrongSignIn(auth, spoofedHeaders(i), null, email)).status);
    }
    expect(statuses).toEqual([401, 401, 401, 401, 401, 429]);
    expect((await signInSecond(auth, "203.0.113.71")).status).toBe(200);
    expect(await rateLimitKeys()).toEqual([
      "127.0.0.1|/sign-in/email",
      expect.stringMatching(/^private-credential\|\/sign-in\/email\|[0-9a-f]{64}$/),
      expect.stringMatching(/^private-credential\|\/sign-in\/email\|[0-9a-f]{64}$/),
    ]);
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

  const signup = (email: string, ip: string) =>
    authRequest("/sign-up/email", { auth, ip, body: { email, password: PASSWORD, name: "Test" } });

  it.each([
    {
      path: "/sign-in/email",
      first: () => wrongSignIn(auth, {}, "203.0.113.71"),
      otherAccount: () => signInSecond(auth, "203.0.113.72"),
      otherPath: () => signup("outside@example.com", "203.0.113.72"),
      statuses: { first: 401, otherAccount: 200, otherPath: 403 },
    },
    {
      path: "/sign-up/email",
      first: () => signup("outside@example.com", "203.0.113.71"),
      otherAccount: () => signup("different@example.com", "203.0.113.72"),
      otherPath: () => signInSecond(auth, "203.0.113.72"),
      statuses: { first: 403, otherAccount: 403, otherPath: 200 },
    },
  ])(
    "caps $path at 1,000 requests across accounts and renews after one minute",
    async ({ path, first, otherAccount, otherPath, statuses }) => {
      const key = `127.0.0.1|${path}`;
      await db.rateLimit.create({ data: { key, count: 999, lastRequest: BigInt(Date.now()) } });

      expect((await first()).status).toBe(statuses.first);
      expect(await db.rateLimit.findUniqueOrThrow({ where: { key } })).toMatchObject({
        count: 1_000,
      });
      expect((await otherAccount()).status).toBe(429);
      expect((await otherPath()).status).toBe(statuses.otherPath);

      await db.rateLimit.update({
        where: { key },
        data: { lastRequest: BigInt(Date.now() - 60_001) },
      });
      expect((await otherAccount()).status).toBe(statuses.otherAccount);
    },
  );

  it("limits private sign-up to three attempts per normalized email", async () => {
    expect((await signup("outside@example.com", "203.0.113.1")).status).toBe(403);
    expect((await signup("OUTSIDE@example.com", "203.0.113.2")).status).toBe(403);
    expect((await signup("outside@example.com", "203.0.113.3")).status).toBe(403);
    expect((await signup("OUTSIDE@example.com", "203.0.113.4")).status).toBe(429);
    expect((await signup("different@example.com", "203.0.113.4")).status).toBe(403);
  });
});

describe("AUTH_TRUSTED_PROXY=vercel", () => {
  const auth = createAuth({ ...getAuthEnv(), AUTH_TRUSTED_PROXY: "vercel" }, db);

  it("uses one counter for each X-Forwarded-For value", async () => {
    for (let i = 0; i < 5; i++) {
      expect((await wrongSignIn(auth, {}, "203.0.113.70")).status).toBe(401);
    }
    expect((await wrongSignIn(auth, {}, "203.0.113.70")).status).toBe(429);
    expect((await signInSecond(auth, "203.0.113.71")).status).toBe(200);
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

  it.each([null, "unknown", "203.0.113.70, 192.0.2.1"])(
    "rejects a missing or invalid forwarding header %j before rate limiting",
    async (ip) => {
      const response = await wrongSignIn(auth, {}, ip);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ message: "Bad request." });
      expect(await rateLimitKeys()).toEqual([]);
    },
  );

  it("rejects repeated header fields combined by Node and Next.js", async () => {
    expect(await signInWithRepeatedForwarding(auth)).toBe(400);
    expect(await rateLimitKeys()).toEqual([]);
    expect(await db.session.count()).toBe(0);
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
    expect((await signInSecond(auth, "203.0.113.75, 192.0.2.1")).status).toBe(200);
    expect(await rateLimitKeys()).toEqual([
      "203.0.113.74|/sign-in/email",
      "203.0.113.75|/sign-in/email",
    ]);
  });

  it.each([null, "203.0.113.74", "203.0.113.74, unknown"])(
    "rejects a missing, short or malformed chain %j before rate limiting",
    async (ip) => {
      for (let i = 0; i < 6; i++) {
        const response = await wrongSignIn(auth, {}, ip);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ message: "Bad request." });
      }
      expect(await rateLimitKeys()).toEqual([]);
      expect((await signInSecond(auth, "203.0.113.75, 192.0.2.1")).status).toBe(200);
    },
  );

  it("uses the address selected from repeated header fields in the counter and session", async () => {
    expect(await signInWithRepeatedForwarding(auth)).toBe(200);
    expect(await rateLimitKeys()).toEqual(["203.0.113.76|/sign-in/email"]);
    const sessions = await db.session.findMany({ select: { ipAddress: true } });
    expect(sessions).toEqual([{ ipAddress: "203.0.113.76" }]);
  });
});
