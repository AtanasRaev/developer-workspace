import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db";
import { DISABLED_AUTH_PATHS, getAuth } from "@/lib/auth";
import {
  authRequest,
  PASSWORD,
  BASE_URL,
  sessionCookie,
  verifyCapturedEmail,
} from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();
const EMAIL = "owner@example.com";

/** Request path for an endpoint path: parameters get synthetic values. */
function concrete(path: string): string {
  return path.replace(":id", "google").replace(":token", "synthetic-token");
}

let cookie: string;

beforeAll(async () => {
  await resetTestDatabase(db);
  const res = await authRequest("/sign-up/email", {
    body: { email: EMAIL, password: PASSWORD, name: "Owner" },
    ip: "192.0.2.90",
  });
  expect(res.status).toBe(200);
  await verifyCapturedEmail(EMAIL);
  const signIn = await authRequest("/sign-in/email", {
    body: { email: EMAIL, password: PASSWORD },
    ip: "192.0.2.90",
  });
  expect(signIn.status).toBe(200);
  cookie = sessionCookie(signIn)!;
});

afterAll(async () => {
  await db.$disconnect();
});

async function rateLimitRows(ip: string): Promise<number> {
  return db.rateLimit.count({ where: { key: { startsWith: `${ip}|` } } });
}

describe("disabled Better Auth endpoints", () => {
  const cases = DISABLED_AUTH_PATHS.flatMap((path) =>
    (["GET", "POST"] as const).map((method) => [path, method] as const),
  ).map(([path, method], index) => [path, method, `203.0.113.${100 + index}`] as const);

  it.each(cases)(
    "%s (%s) returns 404 with a session and the trusted Origin, without a RateLimit row (%s)",
    async (path, method, ip) => {
      const res = await authRequest(concrete(path), {
        method,
        cookie,
        origin: BASE_URL,
        ip,
        body:
          method === "POST"
            ? {
                password: PASSWORD,
                currentPassword: PASSWORD,
                newPassword: randomBytes(24).toString("base64url"),
                name: "Changed",
                image: "javascript:alert(1)",
                email: "other@example.com",
                token: "synthetic-token",
              }
            : undefined,
      });
      expect(res.status).toBe(404);
      expect(await rateLimitRows(ip)).toBe(0);
    },
  );

  it.each([
    ["trailing slash", "/list-sessions/"],
    ["two trailing slashes", "/list-sessions//"],
    ["query string", "/list-sessions?x=1"],
    ["upper case", "/LIST-SESSIONS"],
    ["percent-encoded character", "/list%2Dsessions"],
    ["double slash", "//list-sessions"],
    ["dot segment", "/x/../list-sessions"],
    ["parameterized with trailing slash", "/callback/google/"],
  ])("returns 404 for a different spelling (%s)", async (_label, path) => {
    const res = await authRequest(path, {
      method: "GET",
      cookie,
      origin: BASE_URL,
      ip: "203.0.113.91",
    });
    expect(res.status).toBe(404);
  });

  it("did not change the user, the sessions or the account", async () => {
    const user = await db.user.findUniqueOrThrow({ where: { email: EMAIL } });
    expect(user).toMatchObject({ name: "Owner", image: null });
    expect(await db.session.count()).toBe(1);
    expect(await db.account.count()).toBe(1);
    const signIn = await authRequest("/sign-in/email", {
      body: { email: EMAIL, password: PASSWORD },
      ip: "203.0.113.92",
    });
    expect(signIn.status).toBe(200);
  });
});

describe("enabled Better Auth endpoints", () => {
  it("get-session returns the user", async () => {
    const res = await authRequest("/get-session", { method: "GET", cookie, ip: "203.0.113.93" });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ user: { email: EMAIL } });
  });
});

describe("unknown paths and wrong methods", () => {
  it("40 distinct unknown paths return 404 and write no RateLimit row", async () => {
    await db.rateLimit.deleteMany();
    const prefixes = ["", "/sign-in", "/sign-up", "/forget-password", "/change-password", "/x/y"];
    for (let i = 0; i < 40; i++) {
      const path = `${prefixes[i % prefixes.length]}/unknown-${i}`;
      const method = i % 2 === 0 ? "POST" : "GET";
      const res = await authRequest(path, {
        method,
        cookie,
        origin: BASE_URL,
        ip: `198.18.1.${i}`,
        body: method === "POST" ? {} : undefined,
      });
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
    }
    expect(await db.rateLimit.count()).toBe(0);
  });

  it.each([
    ["GET", "/sign-in/email", "POST"],
    ["GET", "/sign-up/email", "POST"],
    ["GET", "/sign-out", "POST"],
    ["POST", "/get-session", "GET"],
    ["HEAD", "/get-session", "GET"],
  ] as const)("%s %s returns 405 and writes no RateLimit row", async (method, path, allow) => {
    await db.rateLimit.deleteMany();
    const headers = new Headers({ "x-forwarded-for": "198.18.2.1" });
    const res = await getAuth().handler(
      new Request(`${BASE_URL}/api/auth${path}`, { method, headers }),
    );
    expect(res.status).toBe(405);
    expect(res.headers.get("Allow")).toBe(allow);
    expect(await db.rateLimit.count()).toBe(0);
  });

  it("enabled endpoints still work and count", async () => {
    await db.rateLimit.deleteMany();
    const signIn = await authRequest("/sign-in/email", {
      body: { email: EMAIL, password: PASSWORD },
      ip: "198.18.3.1",
    });
    expect(signIn.status).toBe(200);
    const newCookie = sessionCookie(signIn)!;
    const session = await authRequest("/get-session", {
      method: "GET",
      cookie: newCookie,
      ip: "198.18.3.1",
    });
    expect(session.status).toBe(200);
    const signOut = await authRequest("/sign-out", {
      cookie: newCookie,
      origin: BASE_URL,
      ip: "198.18.3.1",
    });
    expect(signOut.status).toBe(200);
    expect(await db.rateLimit.count()).toBe(3);
  });
});
