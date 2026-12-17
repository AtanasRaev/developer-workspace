import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, expect, it } from "vitest";
import { GET as unknown } from "@/app/api/v1/[[...path]]/route";
import { GET as listUsers, OPTIONS as adminOptions } from "@/app/api/v1/admin/users/route";
import { GET as getGrants, POST as addGrant } from "@/app/api/v1/admin/users/[userId]/grants/route";
import { DELETE as revokeGrant } from "@/app/api/v1/admin/users/[userId]/grants/[grantId]/route";
import { getDb } from "@/lib/db";
import { resolveEffectivePlan } from "@/modules/plans/resolver";
import { databaseIdentity } from "../../prisma/db-target-guard";
import { apiRequest } from "../setup/api-request";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser } from "../setup/users";

const db = getDb();
const route = "/admin/users";
const pro = { plan: "PRO", reason: "Beta access" };
const write = { origin: BASE_URL, "content-type": "application/json" };

async function setupUsers() {
  const admin = await createSignedInUser(db, "platform@example.com", "Platform admin");
  await db.user.update({ where: { id: admin.userId }, data: { platformRole: "ADMIN" } });
  const user = await createSignedInUser(db, "beta@example.com", "Beta tester");
  return { admin, user };
}

function history(userId: string, cookie: string, query = "") {
  return apiRequest(getGrants, `${route}/${userId}/grants${query}`, { cookie, params: { userId } });
}
function grant(userId: string, cookie: string | undefined, input: unknown = pro, headers = write) {
  return apiRequest(addGrant, `${route}/${userId}/grants`, {
    method: "POST",
    cookie,
    params: { userId },
    headers,
    body: JSON.stringify(input),
  });
}
function revoke(userId: string, grantId: string, cookie: string, headers = write) {
  return apiRequest(revokeGrant, `${route}/${userId}/grants/${grantId}`, {
    method: "DELETE",
    cookie,
    params: { userId, grantId },
    headers,
  });
}
async function errorCode(response: Response) {
  return (await response.json()).error.code;
}

beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

it("returns the unknown route response before input validation for anonymous, user and demoted sessions", async () => {
  const { admin, user } = await setupUsers();
  const requestId = randomUUID();
  const headers = { "x-request-id": requestId };
  const expected = await apiRequest(unknown, "/missing-admin-path", { headers });
  const expectedBody = await expected.json();
  for (const cookie of [undefined, user.cookie, admin.cookie]) {
    const response = await apiRequest(listUsers, `${route}?limit=0`, { cookie, headers });
    if (cookie === admin.cookie) {
      expect(response.status).toBe(400);
      await db.user.update({ where: { id: admin.userId }, data: { platformRole: "USER" } });
      expect(await db.session.count({ where: { userId: admin.userId } })).toBeGreaterThan(0);
    } else {
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual(expectedBody);
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    const hiddenWrite = await grant(
      "invalid",
      cookie,
      { bogus: true },
      { ...write, origin: "https://example.net" },
    );
    expect(hiddenWrite.status).toBe(404);
    expect(await errorCode(hiddenWrite)).toBe("NOT_FOUND");
    const options = await apiRequest(adminOptions, route, { cookie, method: "OPTIONS", headers });
    expect(options.status).toBe(404);
    expect(options.headers.has("allow")).toBe(false);
  }
  expect(await db.planGrant.count()).toBe(0);
});

it("paginates minimal user records and matches literal case-insensitive email prefixes", async () => {
  const { admin, user } = await setupUsers();
  const other = await createSignedInUser(db, "beta-two@example.com", "Second beta tester");
  const list = (query: string) => apiRequest(listUsers, route + query, { cookie: admin.cookie });
  const first = await list("?emailPrefix=BEta&limit=1");
  expect(first.status).toBe(200);
  const page = await first.json();
  expect(page.data).toEqual([
    {
      id: user.userId,
      name: "Beta tester",
      email: "beta@example.com",
      role: "USER",
      effectivePlan: { plan: "FREE", endsAt: null, grantId: null },
      createdAt: expect.any(String),
    },
  ]);
  const next = await list(`?emailPrefix=beta&cursor=${page.pagination.nextCursor}`);
  const second = await next.json();
  expect(second.data.map(({ id }: { id: string }) => id)).toEqual([other.userId]);
  expect(second.pagination.nextCursor).toBeNull();
  expect((await (await list("?emailPrefix=beta%25")).json()).data).toEqual([]);
  expect((await (await list("?emailPrefix=beta_")).json()).data).toEqual([]);
  for (const query of [
    "?cursor=abc",
    "?limit=101",
    "?limit=1&limit=2",
    "?emailPrefix=%00",
    `?emailPrefix=${"a".repeat(255)}`,
  ]) {
    expect((await list(query)).status).toBe(400);
  }
});

it("validates the origin, input bounds, date and body limit", async () => {
  const { admin, user } = await setupUsers();
  expect(
    (await grant(user.userId, admin.cookie, pro, { ...write, origin: "https://example.net" }))
      .status,
  ).toBe(403);
  expect(
    (await grant(user.userId, admin.cookie, { ...pro, reason: "x".repeat(4200) })).status,
  ).toBe(413);
  for (const input of [
    { ...pro, reason: "x".repeat(241) },
    { ...pro, reason: " " },
    { ...pro, reason: "a\u0000b" },
    { ...pro, endsAt: "2020-01-01T22:00:00Z" },
    { ...pro, plan: "INVALID" },
    { ...pro, extra: true },
  ]) {
    expect((await grant(user.userId, admin.cookie, input)).status).toBe(400);
  }
  expect((await history(randomUUID(), admin.cookie)).status).toBe(404);
  const grantId = randomUUID();
  const bodyOnRevoke = await apiRequest(revokeGrant, `${route}/${user.userId}/grants/${grantId}`, {
    method: "DELETE",
    cookie: admin.cookie,
    params: { userId: user.userId, grantId },
    headers: write,
    body: "{}",
  });
  expect(bodyOnRevoke.status).toBe(413);
  expect(await db.platformAuditEvent.count()).toBe(0);
});

it("serializes concurrent grant and revoke requests and records each change once", async () => {
  const { admin, user } = await setupUsers();
  const responses = await Promise.all([
    grant(user.userId, admin.cookie),
    grant(user.userId, admin.cookie),
    grant(user.userId, admin.cookie, { ...pro, reason: "Other reason" }),
  ]);
  const accepted = responses.filter(({ status }) => status === 200);
  expect(accepted.length).toBeGreaterThan(0);
  expect(responses.map(({ status }) => status)).toContain(409);
  expect(new Set(responses.map(({ status }) => status))).toEqual(new Set([200, 409]));
  const grants = await Promise.all(accepted.map((response) => response.json()));
  const saved = grants[0].data;
  for (const item of grants) expect(item.data).toEqual(saved);
  expect(await db.planGrant.count()).toBe(1);
  expect(await resolveEffectivePlan(user.userId, new Date())).toMatchObject({
    plan: "PRO",
    grantId: saved.id,
  });
  expect((await revoke(admin.userId, saved.id, admin.cookie)).status).toBe(404);
  expect(
    (await revoke(user.userId, saved.id, admin.cookie, { ...write, origin: "https://example.net" }))
      .status,
  ).toBe(403);
  const concurrent = await Promise.all([
    revoke(user.userId, saved.id, admin.cookie),
    revoke(user.userId, saved.id, admin.cookie),
    grant(user.userId, admin.cookie, { plan: "FREE", reason: "Change plan" }),
  ]);
  expect(concurrent[0]!.status).toBe(200);
  expect(concurrent[1]!.status).toBe(200);
  expect(await concurrent[0]!.json()).toEqual(await concurrent[1]!.json());
  if (concurrent[2]!.status === 409) {
    expect(
      (await grant(user.userId, admin.cookie, { plan: "FREE", reason: "Change plan" })).status,
    ).toBe(200);
  } else {
    expect(concurrent[2]!.status).toBe(200);
  }
  const firstPage = await (await history(user.userId, admin.cookie, "?limit=1")).json();
  expect(firstPage.data.user.effectivePlan.plan).toBe("FREE");
  expect(firstPage.data.grants).toHaveLength(1);
  expect(firstPage.data.grants[0].source).toBe("ADMIN_GRANT");
  const lastPage = await (
    await history(user.userId, admin.cookie, `?cursor=${firstPage.pagination.nextCursor}`)
  ).json();
  expect(lastPage.data.grants[0]).toMatchObject({ id: saved.id, revokedBy: admin.userId });
  expect(lastPage.pagination.nextCursor).toBeNull();
  const audit = await db.platformAuditEvent.findMany();
  expect(audit).toHaveLength(3);
  expect(audit).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        action: "PLAN_GRANTED",
        targetUserId: user.userId,
        actorId: admin.userId,
        grantId: saved.id,
      }),
      expect.objectContaining({
        action: "PLAN_REVOKED",
        targetUserId: user.userId,
        actorId: admin.userId,
        grantId: saved.id,
      }),
      expect.objectContaining({
        action: "PLAN_GRANTED",
        targetUserId: user.userId,
        actorId: admin.userId,
        grantId: firstPage.data.grants[0].id,
      }),
    ]),
  );
  await expect(db.platformAuditEvent.deleteMany()).rejects.toThrow("append-only");
});

it("resolves overlapping rows and allows a new grant after expiry", async () => {
  const { admin, user } = await setupUsers();
  const start = new Date("2026-01-01T00:00:00Z");
  const end = new Date("2026-01-01T00:00:01Z");
  const data = {
    userId: user.userId,
    source: "ADMIN_GRANT",
    grantedBy: admin.userId,
    reason: "Fixture",
    endsAt: end,
  } as const;
  const older = await db.planGrant.create({ data: { ...data, startsAt: start, plan: "PRO" } });
  const newer = await db.planGrant.create({
    data: { ...data, startsAt: new Date(+start + 500), plan: "FREE" },
  });
  expect((await resolveEffectivePlan(user.userId, start)).grantId).toBe(older.id);
  expect((await resolveEffectivePlan(user.userId, new Date(+end - 1))).grantId).toBe(newer.id);
  expect((await resolveEffectivePlan(user.userId, end)).grantId).toBeNull();
  expect((await grant(user.userId, admin.cookie)).status).toBe(200);
});

it("requires explicit database confirmation and audits only operator role changes", async () => {
  const { user } = await setupUsers();
  const url = process.env.TEST_DATABASE_URL!;
  const target = databaseIdentity(url);
  const host = target.host.includes(":") ? `[${target.host}]` : target.host;
  const run = (confirmed: boolean, ...args: string[]) =>
    spawnSync(
      process.execPath,
      ["scripts/admin-role.ts", "--", "--email", "BETA@example.com", "--role", "ADMIN", ...args],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          ADMIN_ROLE_DATABASE_URL: url,
          ADMIN_ROLE_CONFIRM_TARGET: confirmed ? `${host}:${target.port}/${target.database}` : "",
        },
      },
    );
  expect(run(false, "--apply").status).toBe(1);
  const dry = run(true);
  expect(dry.status).toBe(0);
  expect(JSON.parse(dry.stdout)).toEqual({ userId: user.userId });
  expect(await db.platformAuditEvent.count()).toBe(0);
  expect((await db.user.findUniqueOrThrow({ where: { id: user.userId } })).platformRole).toBe(
    "USER",
  );
  const applied = run(true, "--apply");
  expect(applied.status).toBe(0);
  const audit = await db.platformAuditEvent.findFirstOrThrow();
  expect(JSON.parse(applied.stdout)).toEqual({ userId: user.userId, auditId: audit.id });
  expect(audit).toMatchObject({
    actorId: null,
    targetUserId: user.userId,
    action: "ROLE_CHANGED",
    previousRole: "USER",
    newRole: "ADMIN",
  });
  expect(JSON.parse(run(true, "--apply").stdout)).toEqual({ userId: user.userId });
  expect(await db.platformAuditEvent.count()).toBe(1);
  expect((await apiRequest(listUsers, route, { cookie: user.cookie })).status).toBe(200);
});
