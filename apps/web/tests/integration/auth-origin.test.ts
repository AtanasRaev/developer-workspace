import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createAuth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getAuthEnv } from "@/lib/env/server";
import { authRequest, BASE_URL, sessionCookie, verifyCapturedEmail } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();
const EMAIL = "owner@example.com";
const PASSWORD = "correct-horse-battery-staple";

async function signUpAndCookie(): Promise<string> {
  const res = await authRequest("/sign-up/email", {
    body: { email: EMAIL, password: PASSWORD, name: "Owner" },
    ip: "198.51.100.10",
  });
  expect(res.status).toBe(200);
  await verifyCapturedEmail(EMAIL);
  const signIn = await authRequest("/sign-in/email", {
    body: { email: EMAIL, password: PASSWORD },
    ip: "198.51.100.10",
  });
  expect(signIn.status).toBe(200);
  return sessionCookie(signIn)!;
}

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

describe("origin and CSRF checks", () => {
  it("uses the configured HTTPS origin for CSRF checks and cookie flags behind a proxy", async () => {
    await signUpAndCookie();
    const publicOrigin = "https://workspace.example.invalid";
    const auth = createAuth(
      {
        ...getAuthEnv(),
        BETTER_AUTH_URL: publicOrigin,
        AUTH_TRUSTED_PROXY: "none",
        TRUSTED_PROXY_HOPS: 1,
      },
      db,
    );
    const options = {
      auth,
      body: { email: EMAIL, password: PASSWORD },
      headers: {
        host: "other.example.invalid",
        "x-forwarded-host": "other.example.invalid",
        "x-forwarded-proto": "http",
        forwarded: "host=other.example.invalid;proto=http",
      },
    };
    const rejected = await authRequest("/sign-in/email", {
      ...options,
      origin: "http://other.example.invalid",
    });
    expect(rejected.status).toBe(403);
    expect(await rejected.json()).toMatchObject({ code: "INVALID_ORIGIN" });

    const accepted = await authRequest("/sign-in/email", { ...options, origin: publicOrigin });
    expect(accepted.status).toBe(200);
    const cookie = accepted.headers
      .getSetCookie()
      .find((value) => value.startsWith("__Host-better-auth.session_token="))!;
    expect(cookie).toMatch(/(?:^|; )Secure(?:;|$)/i);
    expect(cookie).toMatch(/(?:^|; )HttpOnly(?:;|$)/i);
    expect(cookie).toMatch(/(?:^|; )SameSite=Lax(?:;|$)/i);
    expect(cookie).toMatch(/(?:^|; )Path=\/(?:;|$)/i);
    expect(cookie).not.toMatch(/; Domain=/i);
    const session = await authRequest("/get-session", {
      auth,
      method: "GET",
      cookie: cookie.split(";", 1)[0],
    });
    expect(await session.json()).toMatchObject({ user: { email: EMAIL } });
    const signOut = await authRequest("/sign-out", {
      auth,
      cookie: cookie.split(";", 1)[0],
      origin: publicOrigin,
    });
    expect(signOut.status).toBe(200);
    expect(signOut.headers.getSetCookie()).toEqual(
      expect.arrayContaining([expect.stringMatching(/^__Host-better-auth\.session_token=;/)]),
    );
  });

  it("rejects sign-in from an untrusted Origin with 403 INVALID_ORIGIN", async () => {
    await signUpAndCookie();
    const res = await authRequest("/sign-in/email", {
      body: { email: EMAIL, password: PASSWORD },
      origin: "https://evil.example",
      ip: "198.51.100.11",
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "INVALID_ORIGIN" });
    expect(sessionCookie(res)).toBeUndefined();
  });

  it("accepts sign-in from the trusted Origin", async () => {
    await signUpAndCookie();
    const res = await authRequest("/sign-in/email", {
      body: { email: EMAIL, password: PASSWORD },
      origin: BASE_URL,
      ip: "198.51.100.12",
    });
    expect(res.status).toBe(200);
  });

  it("accepts sign-in without a cookie and without Origin (non-browser client)", async () => {
    await signUpAndCookie();
    const res = await authRequest("/sign-in/email", {
      body: { email: EMAIL, password: PASSWORD },
      ip: "198.51.100.13",
    });
    expect(res.status).toBe(200);
  });

  it("rejects sign-out with a cookie and no Origin with 403 MISSING_OR_NULL_ORIGIN", async () => {
    const cookie = await signUpAndCookie();
    const res = await authRequest("/sign-out", { cookie, ip: "198.51.100.14" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "MISSING_OR_NULL_ORIGIN" });
    expect(await db.session.count()).toBe(1);
  });

  it("rejects sign-out with a cookie and Origin: null with 403 MISSING_OR_NULL_ORIGIN", async () => {
    const cookie = await signUpAndCookie();
    const res = await authRequest("/sign-out", { cookie, origin: "null", ip: "198.51.100.15" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "MISSING_OR_NULL_ORIGIN" });
    expect(await db.session.count()).toBe(1);
  });

  it("rejects sign-out with a cookie from an untrusted Origin with 403 INVALID_ORIGIN", async () => {
    const cookie = await signUpAndCookie();
    const res = await authRequest("/sign-out", {
      cookie,
      origin: "https://evil.example",
      ip: "198.51.100.16",
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "INVALID_ORIGIN" });
    expect(await db.session.count()).toBe(1);
  });
});
