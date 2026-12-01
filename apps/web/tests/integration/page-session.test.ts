import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getDb } from "@/lib/db";
import { readPageSession } from "@/lib/page-session";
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
    expect(await readPageSession(cookieHeaders(`${name}=x${value.slice(1)}`))).toBeNull();
  });

  it("returns null for an expired session", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    await db.session.updateMany({ data: { expiresAt: new Date(Date.now() - 60_000) } });
    expect(await readPageSession(cookieHeaders(user.cookie))).toBeNull();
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

  it("throws errors other than UNAUTHENTICATED", async () => {
    const user = await createSignedInUser(db, "owner@example.com");
    const failingDb = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "$queryRaw") {
          return () => Promise.reject(new Error("database is down"));
        }
        return Reflect.get(target, property, receiver) as unknown;
      },
    });
    await expect(readPageSession(cookieHeaders(user.cookie), { db: failingDb })).rejects.toThrow(
      "database is down",
    );
  });
});
