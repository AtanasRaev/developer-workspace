import { randomBytes } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db";
import {
  authRequest,
  PASSWORD,
  BASE_URL,
  SESSION_COOKIE,
  sessionCookie,
  verifyCapturedEmail,
} from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();
const EMAIL = "owner@example.com";

let ipCounter = 0;
/** A new client IP for each request, so the rate limits do not apply in these tests. */
function nextIp(): string {
  ipCounter++;
  return `198.51.100.${ipCounter % 250}`;
}

async function signUpOwner(): Promise<string> {
  const res = await authRequest("/sign-up/email", {
    body: { email: EMAIL, password: PASSWORD, name: "Owner" },
    ip: nextIp(),
  });
  expect(res.status).toBe(200);
  await verifyCapturedEmail(EMAIL, { ip: nextIp() });
  expect((await signIn()).status).toBe(200);
  const user = await db.user.findUniqueOrThrow({ where: { email: EMAIL } });
  return user.id;
}

function signIn(email = EMAIL, password = PASSWORD) {
  return authRequest("/sign-in/email", { body: { email, password }, ip: nextIp() });
}

function getSession(cookie?: string) {
  return authRequest("/get-session", { method: "GET", cookie, ip: nextIp() });
}

async function signInCookie(): Promise<string> {
  const res = await signIn();
  expect(res.status).toBe(200);
  const cookie = sessionCookie(res);
  expect(cookie).toBeDefined();
  return cookie!;
}

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

describe("sign-in", () => {
  it("returns 200 and a session cookie", async () => {
    await signUpOwner();
    const res = await signIn();
    expect(res.status).toBe(200);
    expect(sessionCookie(res)).toBeDefined();
    const setCookie = res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`));
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
  });

  it("returns the same 401 body for a wrong password and an unknown email", async () => {
    await signUpOwner();
    const wrongPassword = await signIn(EMAIL, randomBytes(24).toString("base64url"));
    const unknownEmail = await signIn("nobody@example.com", PASSWORD);
    expect(wrongPassword.status).toBe(401);
    expect(unknownEmail.status).toBe(401);
    const wrongBody = await wrongPassword.json();
    expect(wrongBody).toMatchObject({ code: "INVALID_EMAIL_OR_PASSWORD" });
    expect(await unknownEmail.json()).toEqual(wrongBody);
    expect(sessionCookie(wrongPassword)).toBeUndefined();
    expect(sessionCookie(unknownEmail)).toBeUndefined();
  });

  it("recreates a missing membership and preferences without duplicates", async () => {
    const userId = await signUpOwner();
    const workspace = await db.workspace.findFirstOrThrow({ where: { ownerId: userId } });
    await db.workspaceMember.deleteMany({ where: { userId } });
    await db.userPreferences.deleteMany({ where: { userId } });

    expect((await signIn()).status).toBe(200);

    expect(await db.workspace.count({ where: { ownerId: userId } })).toBe(1);
    const members = await db.workspaceMember.findMany({ where: { userId } });
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ workspaceId: workspace.id, role: "OWNER" });
    expect(await db.userPreferences.count({ where: { userId } })).toBe(1);

    // A second sign-in does not add rows.
    expect((await signIn()).status).toBe(200);
    expect(await db.workspace.count({ where: { ownerId: userId } })).toBe(1);
    expect(await db.workspaceMember.count({ where: { userId } })).toBe(1);
    expect(await db.userPreferences.count({ where: { userId } })).toBe(1);
  });
});

describe("get-session", () => {
  it("returns the user for a valid cookie", async () => {
    const userId = await signUpOwner();
    const cookie = await signInCookie();
    const res = await getSession(cookie);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ user: { id: userId, email: EMAIL } });
    expect(JSON.stringify(body)).not.toMatch(/"password"/i);
  });

  it("returns null without a cookie", async () => {
    const res = await getSession();
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
  });

  it("returns null for a tampered cookie", async () => {
    await signUpOwner();
    const cookie = await signInCookie();
    // Change one character of the token part (before the signature).
    const value = cookie.slice(SESSION_COOKIE.length + 1);
    const index = 3;
    const swapped = value[index] === "A" ? "B" : "A";
    const tampered = `${SESSION_COOKIE}=${value.slice(0, index)}${swapped}${value.slice(index + 1)}`;
    expect(tampered).not.toBe(cookie);
    const res = await getSession(tampered);
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
  });

  it("returns null when the session is expired", async () => {
    await signUpOwner();
    const cookie = await signInCookie();
    await db.session.updateMany({ data: { expiresAt: new Date(Date.now() - 60_000) } });
    const res = await getSession(cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
  });
});

describe("sign-out", () => {
  it("deletes the session, and the cookie no longer works", async () => {
    await signUpOwner();
    const cookie = await signInCookie();
    // The cookie value is "<token>.<signature>" (URL-encoded). The Session row stores the token.
    const token = decodeURIComponent(cookie.slice(SESSION_COOKIE.length + 1)).split(".")[0]!;
    expect(await db.session.count({ where: { token } })).toBe(1);

    const res = await authRequest("/sign-out", { cookie, origin: BASE_URL, ip: nextIp() });
    expect(res.status).toBe(200);
    expect(await db.session.count({ where: { token } })).toBe(0);
    // The other sign-in session of this user stays active.
    expect(await db.session.count()).toBe(1);

    const after = await getSession(cookie);
    expect(after.status).toBe(200);
    expect(await after.json()).toBeNull();
  });

  const signOut = (cookie?: string) =>
    authRequest("/sign-out", { cookie, origin: BASE_URL, ip: nextIp() });

  /** Runs `work` while PostgreSQL refuses to delete a Session row. */
  async function withRefusedDeletion(work: () => Promise<void>) {
    await db.$executeRaw`CREATE FUNCTION refuse_sign_out() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'refused'; END $$`;
    try {
      await db.$executeRaw`CREATE TRIGGER refuse_sign_out BEFORE DELETE ON "Session"
        FOR EACH ROW EXECUTE FUNCTION refuse_sign_out()`;
      await work();
    } finally {
      await db.$executeRaw`DROP FUNCTION refuse_sign_out() CASCADE`;
    }
  }

  it("reports an error and keeps the cookie while the session is still active", async () => {
    await signUpOwner();
    const cookie = await signInCookie();
    const active = await db.session.count();
    await withRefusedDeletion(async () => {
      const res = await signOut(cookie);
      expect(res.status).toBe(500);
      expect(res.headers.getSetCookie()).toEqual([]);
      expect(await res.json()).not.toHaveProperty("success");
      expect(await db.session.count()).toBe(active);
      expect(await (await getSession(cookie)).json()).not.toBeNull();
    });

    // The same cookie ends the session when the database accepts the deletion again.
    const retry = await signOut(cookie);
    expect(retry.status).toBe(200);
    expect(retry.headers.getSetCookie().join()).toContain("Max-Age=0");
    expect(await db.session.count()).toBe(active - 1);
    expect(await (await getSession(cookie)).json()).toBeNull();
  });

  it("reports an error when it cannot check the session, and a retry succeeds", async () => {
    await signUpOwner();
    const cookie = await signInCookie();
    const check = vi.spyOn(db.session, "count").mockRejectedValueOnce(new Error("unavailable"));
    try {
      const res = await signOut(cookie);
      expect(check).toHaveBeenCalledOnce();
      expect(res.status).toBe(500);
      expect(res.headers.getSetCookie()).toEqual([]);
    } finally {
      check.mockRestore();
    }
    expect((await signOut(cookie)).status).toBe(200);
    expect(await (await getSession(cookie)).json()).toBeNull();
  });

  it("gives the same success without an active session, also while deletion is refused", async () => {
    await signUpOwner();
    const cookie = await signInCookie();
    const ended = await signInCookie();
    expect((await signOut(ended)).status).toBe(200);
    const token = decodeURIComponent(cookie.slice(SESSION_COOKIE.length + 1)).split(".")[0]!;
    const forged = `${SESSION_COOKIE}=${encodeURIComponent(`${token}.${randomBytes(32).toString("base64")}`)}`;
    await withRefusedDeletion(async () => {
      for (const value of [undefined, ended, forged]) {
        const res = await signOut(value);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ success: true });
      }
      await db.session.updateMany({
        where: { token },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      expect((await signOut(cookie)).status).toBe(200);
    });
  });

  it("accepts two sign-outs of one session at the same time", async () => {
    await signUpOwner();
    const cookie = await signInCookie();
    const both = await Promise.all([signOut(cookie), signOut(cookie)]);
    expect(both.map((res) => res.status)).toEqual([200, 200]);
    expect(await (await getSession(cookie)).json()).toBeNull();
  });
});
