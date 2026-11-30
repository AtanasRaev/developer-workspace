import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { uuidv7 } from "@/lib/uuidv7";
import { ensurePersonalWorkspace } from "@/modules/identity/bootstrap";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();
const UUIDV7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

/** Wraps the client and counts the `$transaction` calls (one call per attempt). */
function countingDb(): { client: PrismaClient; calls: () => number } {
  let count = 0;
  const client = new Proxy(db, {
    get(target, property, receiver) {
      if (property === "$transaction") {
        return (...args: Parameters<PrismaClient["$transaction"]>) => {
          count++;
          return (target.$transaction as (...a: unknown[]) => Promise<unknown>)(...args);
        };
      }
      return Reflect.get(target, property, receiver);
    },
  });
  return { client, calls: () => count };
}

async function createUser(email = "owner@example.com") {
  return db.user.create({ data: { name: "Owner", email } });
}

/** Checks that the user has exactly one complete personal setup and returns the workspace ID. */
async function expectCompleteSetup(userId: string): Promise<string> {
  const workspaces = await db.workspace.findMany({ where: { ownerId: userId } });
  expect(workspaces).toHaveLength(1);
  const workspace = workspaces[0]!;
  expect(workspace).toMatchObject({
    name: "Personal",
    type: "PERSONAL",
    slug: `p-${workspace.id}`,
  });
  expect(workspace.id).toMatch(UUIDV7);

  const members = await db.workspaceMember.findMany({ where: { userId } });
  expect(members).toHaveLength(1);
  expect(members[0]).toMatchObject({ workspaceId: workspace.id, role: "OWNER" });

  const preferences = await db.userPreferences.findMany({ where: { userId } });
  expect(preferences).toHaveLength(1);
  expect(preferences[0]).toMatchObject({ timezone: "UTC", currency: "EUR" });
  return workspace.id;
}

describe("ensurePersonalWorkspace with the database", () => {
  it("creates one workspace, one OWNER membership and one preferences row", async () => {
    const user = await createUser();
    const { workspaceId } = await ensurePersonalWorkspace(user.id, db);
    expect(await expectCompleteSetup(user.id)).toBe(workspaceId);
  });

  it("returns the same workspace on a repeated call and creates no rows", async () => {
    const user = await createUser();
    const first = await ensurePersonalWorkspace(user.id, db);
    const second = await ensurePersonalWorkspace(user.id, db);
    expect(second).toEqual(first);
    expect(await expectCompleteSetup(user.id)).toBe(first.workspaceId);
    expect(await db.workspace.count()).toBe(1);
    expect(await db.workspaceMember.count()).toBe(1);
    expect(await db.userPreferences.count()).toBe(1);
  });

  it("gives one workspace to 10 concurrent calls for one user", async () => {
    const user = await createUser();
    const { client, calls } = countingDb();
    // Open 10 pool connections first. Otherwise the first transaction ends before the
    // other connections are open, and the calls do not overlap.
    await Promise.all(
      Array.from({ length: 10 }, () => db.$transaction(async (tx) => tx.$executeRaw`SELECT 1`)),
    );

    const started = performance.now();
    const results = await Promise.all(
      Array.from({ length: 10 }, () => ensurePersonalWorkspace(user.id, client)),
    );
    const elapsed = Math.round(performance.now() - started);

    const ids = new Set(results.map((r) => r.workspaceId));
    expect(ids.size).toBe(1);
    expect(await expectCompleteSetup(user.id)).toBe(results[0]!.workspaceId);
    expect(calls()).toBeGreaterThanOrEqual(10);
    // Each call can try at most 3 times.
    expect(calls()).toBeLessThanOrEqual(30);
    console.info(
      `concurrency: 10 calls, ${calls()} transactions, ${calls() - 10} retries, ${elapsed} ms`,
    );
  });

  it("runs the transaction again when a concurrent call creates the workspace first", async () => {
    const user = await createUser();
    let transactions = 0;
    let competitorId: string | undefined;
    // In the first attempt, after findFirst finds no workspace, a different connection
    // commits a PERSONAL workspace for the same owner. The create then fails on the partial
    // unique index. The second attempt must find the committed workspace.
    const client = new Proxy(db, {
      get(target, property, receiver) {
        if (property !== "$transaction") return Reflect.get(target, property, receiver);
        return (fn: (tx: Prisma.TransactionClient) => Promise<unknown>) => {
          transactions++;
          return target.$transaction(async (tx) => {
            if (competitorId) return fn(tx);
            const findFirst = tx.workspace.findFirst.bind(tx.workspace);
            const workspace = Object.assign(Object.create(tx.workspace), {
              async findFirst(args: Prisma.WorkspaceFindFirstArgs) {
                const found = await findFirst(args);
                competitorId = uuidv7();
                await db.workspace.create({
                  data: {
                    id: competitorId,
                    name: "Personal",
                    slug: `p-${competitorId}`,
                    type: "PERSONAL",
                    ownerId: user.id,
                  },
                });
                return found;
              },
            });
            return fn(
              new Proxy(tx, {
                get: (t, key, r) => (key === "workspace" ? workspace : Reflect.get(t, key, r)),
              }),
            );
          });
        };
      },
    });

    const result = await ensurePersonalWorkspace(user.id, client);

    expect(competitorId).toBeDefined();
    expect(result).toEqual({ workspaceId: competitorId });
    expect(transactions).toBe(2);
    expect(await expectCompleteSetup(user.id)).toBe(competitorId);
  });

  it("gives each user their own workspace when two users call concurrently", async () => {
    const a = await createUser("a@example.com");
    const b = await createUser("b@example.com");

    const [ra, rb] = await Promise.all([
      ensurePersonalWorkspace(a.id, db),
      ensurePersonalWorkspace(b.id, db),
    ]);

    expect(ra.workspaceId).not.toBe(rb.workspaceId);
    expect(await expectCompleteSetup(a.id)).toBe(ra.workspaceId);
    expect(await expectCompleteSetup(b.id)).toBe(rb.workspaceId);
  });

  describe("repairs an incomplete setup", () => {
    it("creates the preferences again", async () => {
      const user = await createUser();
      const { workspaceId } = await ensurePersonalWorkspace(user.id, db);
      await db.userPreferences.delete({ where: { userId: user.id } });

      await expect(ensurePersonalWorkspace(user.id, db)).resolves.toEqual({ workspaceId });
      expect(await expectCompleteSetup(user.id)).toBe(workspaceId);
    });

    it("creates the OWNER membership again", async () => {
      const user = await createUser();
      const { workspaceId } = await ensurePersonalWorkspace(user.id, db);
      await db.workspaceMember.deleteMany({ where: { userId: user.id } });

      await expect(ensurePersonalWorkspace(user.id, db)).resolves.toEqual({ workspaceId });
      expect(await expectCompleteSetup(user.id)).toBe(workspaceId);
    });

    it("creates the membership and the preferences again", async () => {
      const user = await createUser();
      const { workspaceId } = await ensurePersonalWorkspace(user.id, db);
      await db.workspaceMember.deleteMany({ where: { userId: user.id } });
      await db.userPreferences.delete({ where: { userId: user.id } });

      await expect(ensurePersonalWorkspace(user.id, db)).resolves.toEqual({ workspaceId });
      expect(await expectCompleteSetup(user.id)).toBe(workspaceId);
    });

    it("creates a new complete setup when the workspace was deleted", async () => {
      const user = await createUser();
      const first = await ensurePersonalWorkspace(user.id, db);
      await db.workspace.delete({ where: { id: first.workspaceId } });
      // The membership is deleted by the cascade.
      expect(await db.workspaceMember.count()).toBe(0);

      const second = await ensurePersonalWorkspace(user.id, db);
      expect(second.workspaceId).not.toBe(first.workspaceId);
      expect(await expectCompleteSetup(user.id)).toBe(second.workspaceId);
    });

    it("changes a non-OWNER role of the owner back to OWNER", async () => {
      const user = await createUser();
      const { workspaceId } = await ensurePersonalWorkspace(user.id, db);
      await db.workspaceMember.update({
        where: { workspaceId_userId: { workspaceId, userId: user.id } },
        data: { role: "MEMBER" },
      });

      await expect(ensurePersonalWorkspace(user.id, db)).resolves.toEqual({ workspaceId });
      expect(await expectCompleteSetup(user.id)).toBe(workspaceId);
    });
  });

  it("rejects an unknown user with P2003, does not try again and creates no rows", async () => {
    const { client, calls } = countingDb();

    const error = await ensurePersonalWorkspace(uuidv7(), client).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
    expect((error as Prisma.PrismaClientKnownRequestError).code).toBe("P2003");
    expect(calls()).toBe(1);
    expect(await db.workspace.count()).toBe(0);
    expect(await db.workspaceMember.count()).toBe(0);
    expect(await db.userPreferences.count()).toBe(0);
  });
});
