import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { isUniqueViolation } from "@/lib/prisma-errors";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

const PERSONAL = "workspace_one_personal_per_owner";
const SLUG = "Workspace_slug_key";
const MEMBER = "WorkspaceMember_pkey";

async function setup() {
  const user = await db.user.create({ data: { name: "Owner", email: "owner@example.com" } });
  const workspace = await db.workspace.create({
    data: { name: "Personal", slug: "personal-1", type: "PERSONAL", ownerId: user.id },
  });
  await db.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" },
  });
  return { user, workspace };
}

function expectOnly(error: unknown, constraint: string) {
  expect(error).toBeInstanceOf(Prisma.PrismaClientKnownRequestError);
  expect((error as Prisma.PrismaClientKnownRequestError).code).toBe("P2002");
  for (const name of [PERSONAL, SLUG, MEMBER]) {
    expect(isUniqueViolation(error, name)).toBe(name === constraint);
  }
}

describe("isUniqueViolation with the database", () => {
  it("detects a second PERSONAL workspace for one owner", async () => {
    const { user } = await setup();
    const error = await db.workspace
      .create({
        data: { name: "Personal 2", slug: "personal-2", type: "PERSONAL", ownerId: user.id },
      })
      .catch((e: unknown) => e);
    expectOnly(error, PERSONAL);
  });

  it("detects a duplicate workspace slug", async () => {
    const { user } = await setup();
    const error = await db.workspace
      .create({ data: { name: "Team", slug: "personal-1", type: "TEAM", ownerId: user.id } })
      .catch((e: unknown) => e);
    expectOnly(error, SLUG);
  });

  it("detects a duplicate workspace membership", async () => {
    const { user, workspace } = await setup();
    const error = await db.workspaceMember
      .create({ data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" } })
      .catch((e: unknown) => e);
    expectOnly(error, MEMBER);
  });

  it("detects a conflict inside an interactive transaction", async () => {
    const { user } = await setup();
    const error = await db
      .$transaction(async (tx) => {
        await tx.workspace.create({
          data: { name: "Team", slug: "team-1", type: "TEAM", ownerId: user.id },
        });
        return tx.workspace.create({
          data: { name: "Personal 2", slug: "personal-2", type: "PERSONAL", ownerId: user.id },
        });
      })
      .catch((e: unknown) => e);
    expectOnly(error, PERSONAL);
    // The transaction was rolled back.
    expect(await db.workspace.count({ where: { ownerId: user.id } })).toBe(1);
  });

  it("does not throw for createMany with skipDuplicates on existing keys", async () => {
    const { user, workspace } = await setup();
    await db.userPreferences.create({ data: { userId: user.id } });

    const members = await db.workspaceMember.createMany({
      data: [{ workspaceId: workspace.id, userId: user.id, role: "OWNER" }],
      skipDuplicates: true,
    });
    const preferences = await db.userPreferences.createMany({
      data: [{ userId: user.id }],
      skipDuplicates: true,
    });

    expect(members.count).toBe(0);
    expect(preferences.count).toBe(0);
  });
});
