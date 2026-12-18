import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { GET as unknown } from "@/app/api/v1/[[...path]]/route";
import { GET as listUsers, OPTIONS as adminOptions } from "@/app/api/v1/admin/users/route";
import { GET as getGrants, POST as addGrant } from "@/app/api/v1/admin/users/[userId]/grants/route";
import { DELETE as revokeGrant } from "@/app/api/v1/admin/users/[userId]/grants/[grantId]/route";
import { getDb } from "@/lib/db";
import { revokePlan } from "@/modules/plans/admin";
import * as resolver from "@/modules/plans/resolver";
import {
  assertConnectedToTestDatabase,
  assertTestDatabaseUrl,
  databaseIdentity,
} from "../../prisma/db-target-guard";
import { changePlatformRole } from "../../scripts/admin-role-operation";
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

it("uses the unknown API response when the platform role check fails", async () => {
  const { user } = await setupUsers();
  const headers = { "x-request-id": randomUUID() };
  const expected = await apiRequest(unknown, "/missing-admin-path", { headers });
  const role = vi.spyOn(db.user, "findUnique").mockRejectedValueOnce(new Error("Fixture error"));
  try {
    const response = await apiRequest(listUsers, `${route}?limit=0`, {
      cookie: user.cookie,
      headers,
    });
    expect(response.status).toBe(expected.status);
    expect([...response.headers]).toEqual([...expected.headers]);
    expect(await response.text()).toBe(await expected.text());
    expect(role).toHaveBeenCalledWith({
      where: { id: user.userId },
      select: { platformRole: true },
    });
  } finally {
    role.mockRestore();
  }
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
  expect(await resolver.resolveEffectivePlan(user.userId, new Date())).toMatchObject({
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

it("keeps Pro while an overlapping Pro grant is active and allows a new grant after expiry", async () => {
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
  await db.planGrant.create({
    data: { ...data, startsAt: new Date(+start + 500), plan: "FREE" },
  });
  expect((await resolver.resolveEffectivePlan(user.userId, start)).grantId).toBe(older.id);
  expect((await resolver.resolveEffectivePlan(user.userId, new Date(+end - 1))).grantId).toBe(
    older.id,
  );
  expect((await resolver.resolveEffectivePlan(user.userId, end)).grantId).toBeNull();
  expect((await grant(user.userId, admin.cookie)).status).toBe(200);
});

it.each([-300_000, 300_000])(
  "uses database time when the application clock differs by %i ms",
  async (skew) => {
    const { admin, user } = await setupUsers();
    const [{ now }] = await db.$queryRaw<[{ now: Date }]>`SELECT now()`;
    const expired = new Date(+now - 1000);
    await db.planGrant.create({
      data: {
        userId: user.userId,
        plan: "PRO",
        startsAt: new Date(+now - 2000),
        endsAt: expired,
        reason: "Expired synthetic grant",
        source: "ADMIN_GRANT",
        grantedBy: admin.userId,
      },
    });
    const list = async () => {
      const response = await apiRequest(listUsers, `${route}?emailPrefix=beta`, {
        cookie: admin.cookie,
      });
      expect(response.status).toBe(200);
      return (await response.json()).data[0].effectivePlan;
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(+now + skew);
    try {
      expect(await resolver.resolveCurrentPlan(user.userId)).toMatchObject({ plan: "FREE" });
      expect(await list()).toMatchObject({ plan: "FREE" });
      expect(
        (await grant(user.userId, admin.cookie, { ...pro, endsAt: expired.toISOString() })).status,
      ).toBe(400);
      const endsAt = new Date(+now + 120_000).toISOString();
      const response = await grant(user.userId, admin.cookie, { ...pro, endsAt });
      expect(response.status).toBe(200);
      const { id, startsAt } = (await response.json()).data;
      const [{ now: afterGrant }] = await db.$queryRaw<[{ now: Date }]>`SELECT now()`;
      expect(Date.parse(startsAt)).toBeGreaterThanOrEqual(+now);
      expect(Date.parse(startsAt)).toBeLessThanOrEqual(+afterGrant);
      const effectivePlan = { plan: "PRO", grantId: id, endsAt };
      expect(await resolver.resolveCurrentPlan(user.userId)).toEqual(effectivePlan);
      expect(await list()).toEqual(effectivePlan);
      expect(
        (await (await history(user.userId, admin.cookie)).json()).data.user.effectivePlan,
      ).toEqual(effectivePlan);

      const revoked = await revoke(user.userId, id, admin.cookie);
      expect(revoked.status).toBe(200);
      const [{ now: afterRevoke }] = await db.$queryRaw<[{ now: Date }]>`SELECT now()`;
      const revokedAt = Date.parse((await revoked.json()).data.revokedAt);
      expect(revokedAt).toBeGreaterThanOrEqual(+afterGrant);
      expect(revokedAt).toBeLessThanOrEqual(+afterRevoke);
    } finally {
      vi.useRealTimers();
    }
  },
);

it("keeps the effective plan and history in one snapshot across a committed revocation", async () => {
  const { admin, user } = await setupUsers();
  const created = await grant(user.userId, admin.cookie);
  expect(created.status).toBe(200);
  const grantId = (await created.json()).data.id;
  const resolve = resolver.resolveCurrentPlan;
  const current = vi
    .spyOn(resolver, "resolveCurrentPlan")
    .mockImplementationOnce(async (userId, tx) => {
      expect(await tx!.$queryRaw`SHOW transaction_read_only`).toEqual([
        { transaction_read_only: "on" },
      ]);
      const plan = await resolve(userId, tx);
      await revokePlan(admin.userId, user.userId, grantId);
      return plan;
    });
  try {
    const before = await history(user.userId, admin.cookie);
    expect(before.status).toBe(200);
    expect((await before.json()).data).toMatchObject({
      user: { effectivePlan: { plan: "PRO", grantId } },
      grants: [{ id: grantId, revokedAt: null }],
    });
    expect(current).toHaveBeenCalledOnce();
    const after = await history(user.userId, admin.cookie);
    expect((await after.json()).data).toMatchObject({
      user: { effectivePlan: { plan: "FREE", grantId: null } },
      grants: [{ id: grantId, revokedAt: expect.any(String) }],
    });
  } finally {
    current.mockRestore();
  }
});

it("paginates grant history by start time and then ID", async () => {
  const { admin, user } = await setupUsers();
  const [low, middle, high] = [
    "00000000-0000-4000-8000-000000000001",
    "00000000-0000-4000-8000-000000000002",
    "00000000-0000-4000-8000-000000000003",
  ] as const;
  const older = new Date("2026-01-01T00:00:00.001Z");
  const newer = new Date("2026-01-01T00:00:00.002Z");
  await db.planGrant.createMany({
    data: [
      { id: low, startsAt: newer },
      { id: high, startsAt: older },
      { id: middle, startsAt: newer },
    ].map((row) => ({
      ...row,
      userId: user.userId,
      grantedBy: admin.userId,
      reason: "History fixture",
      source: "ADMIN_GRANT",
      plan: "PRO",
    })),
  });
  let query = "?limit=1";
  for (const id of [middle, low, high]) {
    const response = await history(user.userId, admin.cookie, query);
    expect(response.status).toBe(200);
    const page = await response.json();
    expect(page.data.grants.map((grant: { id: string }) => grant.id)).toEqual([id]);
    const cursor = page.pagination.nextCursor;
    if (id === high) {
      expect(cursor).toBeNull();
    } else {
      expect(Buffer.from(cursor, "base64url").toString()).toBe(`${newer.toISOString()}|${id}`);
      query = `?limit=1&cursor=${cursor}`;
    }
  }
  expect((await history(user.userId, admin.cookie, "?cursor=abc")).status).toBe(400);
});

it("requires database confirmation and audits only operator role changes", async () => {
  const { user } = await setupUsers();
  const url = assertTestDatabaseUrl(process.env.TEST_DATABASE_URL);
  const [{ name }] = await db.$queryRaw<[{ name: string }]>`SELECT current_database() AS name`;
  assertConnectedToTestDatabase(name);
  const target = databaseIdentity(url);
  const host = target.host.includes(":") ? `[${target.host}]` : target.host;
  const confirmTarget = `${host}:${target.port}/${target.database}`;
  const options = { url, confirmTarget, email: "BETA@example.com", role: "ADMIN" } as const;

  await expect(
    changePlatformRole({ ...options, confirmTarget: "", apply: true }),
  ).rejects.toThrow();
  expect(await changePlatformRole({ ...options, apply: false })).toEqual({ userId: user.userId });
  expect(await db.platformAuditEvent.count()).toBe(0);
  expect((await db.user.findUniqueOrThrow({ where: { id: user.userId } })).platformRole).toBe(
    "USER",
  );

  const applied = await changePlatformRole({ ...options, apply: true });
  const audit = await db.platformAuditEvent.findFirstOrThrow();
  expect(applied).toEqual({ userId: user.userId, auditId: audit.id });
  expect(audit).toMatchObject({
    actorId: null,
    targetUserId: user.userId,
    action: "ROLE_CHANGED",
    previousRole: "USER",
    newRole: "ADMIN",
  });
  expect(await changePlatformRole({ ...options, apply: true })).toEqual({ userId: user.userId });
  expect(await db.platformAuditEvent.count()).toBe(1);
  expect((await apiRequest(listUsers, route, { cookie: user.cookie })).status).toBe(200);
  expect(await changePlatformRole({ ...options, role: "USER", apply: true })).toHaveProperty(
    "auditId",
  );
  expect((await apiRequest(listUsers, route, { cookie: user.cookie })).status).toBe(404);
});
