import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db";
import { authRequest, BASE_URL, sessionCookie } from "../setup/auth-request";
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
  return sessionCookie(res)!;
}

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

describe("origin and CSRF checks", () => {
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
