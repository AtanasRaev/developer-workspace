import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

async function createUser(email = "owner@example.com") {
  return db.user.create({ data: { name: "Owner", email } });
}

function uniqueViolationTarget(error: unknown): string | undefined {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    return JSON.stringify(error.meta ?? {});
  }
  return undefined;
}

describe("database foundation", () => {
  it("connects to the test database", async () => {
    const [row] = await db.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    expect(row?.name).toMatch(/_test$/);
  });

  it("has all migrations applied", async () => {
    const rows = await db.$queryRaw<{ migration_name: string }[]>`
      SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL`;
    const names = rows.map((r) => r.migration_name);
    expect(names).toContain("20261130170000_init");
    expect(names).toContain("20261130200000_auth");
  });

  it("has the authentication tables with uuid identifiers", async () => {
    const rows = await db.$queryRaw<{ table_name: string; data_type: string }[]>`
      SELECT table_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'id'
        AND table_name IN ('Session', 'Account', 'Verification', 'RateLimit')
      ORDER BY table_name`;
    expect(rows).toEqual([
      { table_name: "Account", data_type: "uuid" },
      { table_name: "RateLimit", data_type: "uuid" },
      { table_name: "Session", data_type: "uuid" },
      { table_name: "Verification", data_type: "uuid" },
    ]);
  });

  it("generates UUIDv7 identifiers", async () => {
    const user = await createUser();
    expect(user.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it("allows only one PERSONAL workspace per owner", async () => {
    const user = await createUser();
    await db.workspace.create({
      data: { name: "Personal", slug: "personal-1", type: "PERSONAL", ownerId: user.id },
    });

    const second = db.workspace.create({
      data: { name: "Personal 2", slug: "personal-2", type: "PERSONAL", ownerId: user.id },
    });
    const error = await second.catch((e: unknown) => e);
    expect(uniqueViolationTarget(error)).toBeDefined();
    expect(await db.workspace.count({ where: { ownerId: user.id, type: "PERSONAL" } })).toBe(1);
  });

  it("allows more than one TEAM workspace per owner", async () => {
    const user = await createUser();
    await db.workspace.createMany({
      data: [
        { name: "Team A", slug: "team-a", type: "TEAM", ownerId: user.id },
        { name: "Team B", slug: "team-b", type: "TEAM", ownerId: user.id },
      ],
    });
    expect(await db.workspace.count({ where: { ownerId: user.id } })).toBe(2);
  });

  it("rejects a duplicate workspace membership", async () => {
    const user = await createUser();
    const workspace = await db.workspace.create({
      data: { name: "Personal", slug: "personal", type: "PERSONAL", ownerId: user.id },
    });
    const data = { workspaceId: workspace.id, userId: user.id, role: "OWNER" as const };
    await db.workspaceMember.create({ data });
    const error = await db.workspaceMember.create({ data }).catch((e: unknown) => e);
    expect(uniqueViolationTarget(error)).toBeDefined();
  });

  it("rejects a currency code that is not three upper-case letters", async () => {
    const user = await createUser();
    await expect(
      db.userPreferences.create({ data: { userId: user.id, currency: "eur" } }),
    ).rejects.toThrow();
    const prefs = await db.userPreferences.create({ data: { userId: user.id } });
    expect(prefs).toMatchObject({ timezone: "UTC", currency: "EUR" });
  });

  it("does not delete a user who owns a workspace", async () => {
    const user = await createUser();
    await db.workspace.create({
      data: { name: "Personal", slug: "personal", type: "PERSONAL", ownerId: user.id },
    });
    await expect(db.user.delete({ where: { id: user.id } })).rejects.toThrow();
  });

  it("stores timestamps as timestamptz", async () => {
    const rows = await db.$queryRaw<
      { table_name: string; column_name: string; data_type: string }[]
    >`
      SELECT table_name, column_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public'
        AND (column_name IN ('createdAt', 'updatedAt') OR column_name LIKE '%ExpiresAt'
          OR column_name = 'expiresAt')`;
    const columns = rows.map((r) => `${r.table_name}.${r.column_name}`);
    expect(columns).toEqual(
      expect.arrayContaining([
        "User.createdAt",
        "Session.expiresAt",
        "Session.updatedAt",
        "Account.accessTokenExpiresAt",
        "Account.refreshTokenExpiresAt",
        "Account.createdAt",
        "Verification.expiresAt",
        "Verification.updatedAt",
      ]),
    );
    for (const row of rows) {
      expect(row.data_type).toBe("timestamp with time zone");
    }
  });

  it("stores RateLimit.lastRequest as epoch milliseconds in bigint", async () => {
    const [row] = await db.$queryRaw<{ data_type: string }[]>`
      SELECT data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'RateLimit' AND column_name = 'lastRequest'`;
    expect(row?.data_type).toBe("bigint");
  });
});
