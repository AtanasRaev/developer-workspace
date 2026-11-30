import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createAuth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getAuthEnv } from "@/lib/env/server";
import { authRequest, sessionCookie } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();
const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const PASSWORD = "correct-horse-battery-staple";
const NOT_ALLOWED = {
  code: "SIGNUP_NOT_ALLOWED",
  message: "Registration is not allowed for this email address.",
};

let ipCounter = 0;
/** A new client IP for each request, so the sign-up rate limit (3 per minute) does not apply. */
function nextIp(): string {
  ipCounter++;
  return `198.51.100.${ipCounter % 250}`;
}

function signUp(email: string, password = PASSWORD) {
  return authRequest("/sign-up/email", {
    body: { email, password, name: "Test User" },
    ip: nextIp(),
  });
}

async function countRows() {
  const [users, sessions, accounts, workspaces, members, preferences] = await Promise.all([
    db.user.count(),
    db.session.count(),
    db.account.count(),
    db.workspace.count(),
    db.workspaceMember.count(),
    db.userPreferences.count(),
  ]);
  return { users, sessions, accounts, workspaces, members, preferences };
}

const NO_ROWS = { users: 0, sessions: 0, accounts: 0, workspaces: 0, members: 0, preferences: 0 };

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

describe("sign-up with an allowed email", () => {
  it("creates the user, a session cookie and the personal workspace", async () => {
    const res = await signUp("owner@example.com");
    expect(res.status).toBe(200);
    expect(sessionCookie(res)).toBeDefined();

    const users = await db.user.findMany();
    expect(users).toHaveLength(1);
    const user = users[0]!;
    expect(user.email).toBe("owner@example.com");
    expect(await db.workspace.count({ where: { ownerId: user.id, type: "PERSONAL" } })).toBe(1);
    expect(await db.workspaceMember.count({ where: { userId: user.id, role: "OWNER" } })).toBe(1);
    expect(await db.userPreferences.count({ where: { userId: user.id } })).toBe(1);
  });

  it("stores the email in lowercase", async () => {
    const res = await signUp("Owner@Example.com");
    expect(res.status).toBe(200);
    const user = await db.user.findFirstOrThrow();
    expect(user.email).toBe("owner@example.com");
  });

  it("normalizes the allowlist entries (case and spaces)", async () => {
    const res = await signUp("SECOND@example.com");
    expect(res.status).toBe(200);
    const user = await db.user.findFirstOrThrow();
    expect(user.email).toBe("second@example.com");
  });

  it("uses UUIDv7 ids for the user, the session and the account", async () => {
    expect((await signUp("owner@example.com")).status).toBe(200);
    const user = await db.user.findFirstOrThrow();
    const session = await db.session.findFirstOrThrow();
    const account = await db.account.findFirstOrThrow();
    expect(user.id).toMatch(UUIDV7);
    expect(session.id).toMatch(UUIDV7);
    expect(account.id).toMatch(UUIDV7);
    expect(account.providerId).toBe("credential");
  });

  it("does not return the password or the hash in the response body", async () => {
    const res = await signUp("owner@example.com");
    expect(res.status).toBe(200);
    const text = await res.text();
    const account = await db.account.findFirstOrThrow();
    expect(account.password).toBeTruthy();
    expect(text).not.toContain(PASSWORD);
    expect(text).not.toContain(account.password!);
    expect(text).not.toMatch(/"password"/i);
  });
});

describe("sign-up with an email that is not allowed", () => {
  it("returns 403 SIGNUP_NOT_ALLOWED and creates no rows", async () => {
    const res = await signUp("stranger@example.com");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(NOT_ALLOWED);
    expect(sessionCookie(res)).toBeUndefined();
    expect(await countRows()).toEqual(NO_ROWS);
  });

  it("returns the same response when the email already exists (no enumeration)", async () => {
    await db.user.create({ data: { name: "Existing", email: "existing@example.com" } });
    const existing = await signUp("existing@example.com");
    const unknown = await signUp("unknown@example.com");
    expect(existing.status).toBe(403);
    expect(unknown.status).toBe(403);
    const existingBody = await existing.json();
    expect(existingBody).toEqual(NOT_ALLOWED);
    expect(existingBody).toEqual(await unknown.json());
    expect(await db.user.count()).toBe(1);
  });

  it("checks the allowlist before the password length", async () => {
    const res = await signUp("stranger@example.com", "short");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(NOT_ALLOWED);
  });

  it.each([
    ["an empty", ""],
    ["a missing", undefined],
  ])("rejects all emails when the allowlist is %s value", async (_label, value) => {
    const auth = createAuth({ ...getAuthEnv(), SIGNUP_ALLOWED_EMAILS: value }, db);
    const res = await authRequest("/sign-up/email", {
      body: { email: "owner@example.com", password: PASSWORD, name: "Owner" },
      ip: nextIp(),
      auth,
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual(NOT_ALLOWED);
    expect(await countRows()).toEqual(NO_ROWS);
  });

  it("is also rejected by the database hook (internalAdapter.createUser)", async () => {
    const auth = createAuth(getAuthEnv(), db);
    const ctx = await auth.$context;
    await expect(
      ctx.internalAdapter.createUser(
        {
          email: "stranger@example.com",
          name: "Stranger",
          emailVerified: false,
        },
        { method: "email-password" },
      ),
    ).rejects.toMatchObject({ statusCode: 403, body: { code: "SIGNUP_NOT_ALLOWED" } });
    expect(await db.user.count()).toBe(0);
  });
});

describe("sign-up with an allowed email that already exists", () => {
  it("returns 422 USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL (Better Auth default)", async () => {
    expect((await signUp("owner@example.com")).status).toBe(200);
    const res = await signUp("OWNER@example.com");
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({ code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" });
    expect(await db.user.count()).toBe(1);
  });
});

describe("password length", () => {
  it("rejects 14 characters with 400 PASSWORD_TOO_SHORT", async () => {
    const res = await signUp("owner@example.com", "a".repeat(14));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "PASSWORD_TOO_SHORT" });
    expect(await db.user.count()).toBe(0);
  });

  it("accepts 15 characters", async () => {
    const res = await signUp("owner@example.com", "a".repeat(15));
    expect(res.status).toBe(200);
  });

  it("accepts 128 characters", async () => {
    const res = await signUp("owner@example.com", "a".repeat(128));
    expect(res.status).toBe(200);
  });

  it("rejects 129 characters with 400 PASSWORD_TOO_LONG", async () => {
    const res = await signUp("owner@example.com", "a".repeat(129));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: "PASSWORD_TOO_LONG" });
    expect(await db.user.count()).toBe(0);
  });
});
