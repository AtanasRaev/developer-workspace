import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getAuth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { PAGE_FAILURE_MESSAGE } from "@/lib/page-errors";
import { readPageSession } from "@/lib/page-session";
import { getUserName } from "@/modules/identity/me";
import { captureLogs, type LogLine } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";
import { cookieHeaders, createSignedInUser } from "../setup/users";

const db = getDb();
const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await resetTestDatabase(db);
});

describe("readPageSession (server components)", () => {
  it("returns null without a session cookie", async () => {
    expect(await readPageSession(cookieHeaders())).toBeNull();
  });

  it("returns null for a tampered cookie", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    const [name, value] = user.cookie.split("=", 2) as [string, string];
    const replacement = value.startsWith("x") ? "y" : "x";
    expect(
      await readPageSession(cookieHeaders(`${name}=${replacement}${value.slice(1)}`)),
    ).toBeNull();
  });

  it("returns null for an expired session", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    await db.session.updateMany({ data: { expiresAt: new Date(Date.now() - 60_000) } });
    expect(await readPageSession(cookieHeaders(user.cookie))).toBeNull();
  });

  it("rejects an expired session without deleting it in read-only mode", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    const where = { userId: user.userId };
    await db.session.updateMany({ where, data: { expiresAt: new Date(Date.now() - 60_000) } });
    const count = await db.session.count({ where });
    expect(await readPageSession(cookieHeaders(user.cookie), { readOnly: true })).toBeNull();
    expect(await db.session.count({ where })).toBe(count);
  });

  it("keeps expired sessions in read-only mode with an explicit auth instance", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    const where = { userId: user.userId };
    await db.session.updateMany({ where, data: { expiresAt: new Date(Date.now() - 60_000) } });
    const count = await db.session.count({ where });
    expect(count).toBeGreaterThan(0);

    const headers = cookieHeaders(user.cookie);
    const result = await readPageSession(headers, { readOnly: true });
    expect(result).toBeNull();
    expect(await db.session.count({ where })).toBe(count);

    expect(await readPageSession(headers, { readOnly: true, auth: getAuth() })).toBe(result);
    expect(await db.session.count({ where })).toBe(count);
  });

  it("returns null for a session deleted in the database (stale cookie)", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    await db.session.deleteMany({ where: { userId: user.userId } });
    expect(await readPageSession(cookieHeaders(user.cookie))).toBeNull();
  });

  it("returns the principal and does not refresh a session after updateAge", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    // Sign-up and sign-in each made a session. Both are older than updateAge now.
    const expiresAt = new Date(Date.now() + 5 * DAY_MS);
    await db.session.updateMany({ where: { userId: user.userId }, data: { expiresAt } });

    const principal = await readPageSession(cookieHeaders(user.cookie));
    expect(principal).toMatchObject({ userId: user.userId, authMethod: "session" });
    const rows = await db.session.findMany({ where: { userId: user.userId } });
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.expiresAt.getTime()).toBe(expiresAt.getTime());
    }
  });

  it("reads the principal and layout name without repairing the Personal setup", async () => {
    const { userId, cookie } = await createSignedInUser(db, "owner@example.com");
    const where = { userId };
    await db.workspaceMember.deleteMany({ where });
    await db.userPreferences.deleteMany({ where });
    const principal = await readPageSession(cookieHeaders(cookie), { readOnly: true });
    expect(principal).toMatchObject({ userId, authMethod: "session" });
    expect(await getUserName(principal!)).toBe("Test User");
    expect(await db.workspaceMember.count({ where })).toBe(0);
    expect(await db.userPreferences.count({ where })).toBe(0);
  });

  it("logs other errors as { name, code } and throws a generic error without a cause", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    const failingDb = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "$queryRaw") {
          return () => Promise.reject(new Error("database is down"));
        }
        return Reflect.get(target, property, receiver) as unknown;
      },
    });
    const logs = captureLogs();
    let thrown: unknown;
    let lines: LogLine[];
    let text: string;
    try {
      await readPageSession(cookieHeaders(user.cookie), { db: failingDb });
    } catch (error) {
      thrown = error;
    } finally {
      // Read the capture before restore: mockRestore() clears the recorded calls.
      lines = logs.lines();
      text = logs.text();
      logs.restore();
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toBe(PAGE_FAILURE_MESSAGE);
    expect((thrown as Error).cause).toBeUndefined();
    const failures = lines.filter((line) => line.event === "page.unhandled_error");
    expect(failures).toHaveLength(1);
    expect(failures[0]?.error).toEqual({ name: "Error" });
    expect(text).not.toContain("database is down");
  });
});
