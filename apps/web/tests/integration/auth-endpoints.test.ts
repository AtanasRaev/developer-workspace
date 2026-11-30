import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db";
import { DISABLED_AUTH_PATHS } from "@/lib/auth";
import { authRequest, BASE_URL, sessionCookie } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();
const EMAIL = "owner@example.com";
const PASSWORD = "correct-horse-battery-staple";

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
  cookie = sessionCookie(res)!;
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
                newPassword: "another-long-password-0001",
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
