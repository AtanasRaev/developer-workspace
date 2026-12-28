import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  GET as getLastActive,
  PATCH as patchLastActive,
} from "@/app/api/v1/workspaces/[id]/last-active/route";
import { GET as overview } from "@/app/api/v1/workspaces/[id]/team-overview/route";
import { DELETE as remove } from "@/app/api/v1/workspaces/[id]/members/route";
import { Prisma } from "@/generated/prisma/client";
import { Client, type QueryConfig, type QueryResult } from "pg";
import { captureLogs } from "../setup/logs";
import { GET as me } from "@/app/api/v1/me/route";
import { DELETE as leaveTeam } from "@/app/api/v1/workspaces/[id]/members/self/route";
import {
  GET as getPreference,
  PATCH as setPreference,
  POST as recordActivity,
} from "@/app/api/v1/workspaces/[id]/presence/route";
import { GET as listOnline } from "@/app/api/v1/workspaces/[id]/presence/online/route";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

const jsonHeaders = { origin: "http://localhost:3000", "content-type": "application/json" };

function preference(id: string, cookie: string) {
  return apiRequest(getPreference, `/workspaces/${id}/presence`, { params: { id }, cookie });
}

function updatePresence(
  id: string,
  cookie: string | undefined,
  method: "PATCH" | "POST",
  body: object,
  origin = jsonHeaders.origin,
) {
  return apiRequest(
    method === "PATCH" ? setPreference : recordActivity,
    `/workspaces/${id}/presence`,
    {
      method,
      params: { id },
      cookie,
      headers: { ...jsonHeaders, origin },
      body: JSON.stringify(body),
    },
  );
}

function online(id: string, cookie?: string) {
  return apiRequest(listOnline, `/workspaces/${id}/presence/online`, { params: { id }, cookie });
}

async function expectOnline(
  id: string,
  cookie: string,
  members: { userId: string; name: string }[],
) {
  const response = await online(id, cookie);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ data: members });
}

function storedPresence(workspaceId: string, userId: string) {
  return db.workspaceMember.findUniqueOrThrow({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { shareOnlinePresence: true, onlineUntil: true, shareWorkStatus: true },
  });
}

async function fixture() {
  const owner = await createSignedInUser(db, "owner@example.com", "Team owner");
  const member = await createSignedInUser(db, "member@example.com", "Team member");
  const team = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  const { data } = await (await preference(team, member.cookie)).json();
  expect(data).toEqual({ shareOnlinePresence: false, membershipVersion: expect.any(String) });
  return { owner, member, team, membershipVersion: data.membershipVersion as string };
}

describe("Team online presence", () => {
  it("defaults to off and lets each member opt in or out for each Team", async () => {
    const { owner, member, team, membershipVersion } = await fixture();
    const otherTeam = await createTeamWorkspace(db, member.userId);

    expect((await updatePresence(team, member.cookie, "POST", { membershipVersion })).status).toBe(
      204,
    );
    await expectOnline(team, owner.cookie, []);
    expect(await storedPresence(team, member.userId)).toEqual({
      shareOnlinePresence: false,
      onlineUntil: null,
      shareWorkStatus: false,
    });

    const enabled = await updatePresence(team, member.cookie, "PATCH", {
      membershipVersion,
      shareOnlinePresence: true,
    });
    expect(enabled.status).toBe(200);
    expect(await enabled.json()).toEqual({ data: { shareOnlinePresence: true } });
    await expectOnline(team, owner.cookie, [{ userId: member.userId, name: "Team member" }]);
    await expectOnline(otherTeam, member.cookie, []);
    expect((await storedPresence(team, owner.userId)).shareOnlinePresence).toBe(false);

    const disabled = await updatePresence(team, member.cookie, "PATCH", {
      membershipVersion,
      shareOnlinePresence: false,
    });
    expect(disabled.status).toBe(200);
    expect(await disabled.json()).toEqual({ data: { shareOnlinePresence: false } });
    expect((await updatePresence(team, member.cookie, "POST", { membershipVersion })).status).toBe(
      204,
    );
    await expectOnline(team, owner.cookie, []);
    expect(await storedPresence(team, member.userId)).toEqual({
      shareOnlinePresence: false,
      onlineUntil: null,
      shareWorkStatus: false,
    });
  });

  it("expires after five minutes and renews only on Team activity", async () => {
    const { owner, member, team, membershipVersion } = await fixture();
    expect(
      (
        await updatePresence(team, member.cookie, "PATCH", {
          membershipVersion,
          shareOnlinePresence: true,
        })
      ).status,
    ).toBe(200);

    await db.$executeRaw`
      UPDATE "WorkspaceMember" SET "onlineUntil" = statement_timestamp() - INTERVAL '1 millisecond'
      WHERE "workspaceId" = ${team}::uuid AND "userId" = ${member.userId}::uuid
    `;
    const expired = await storedPresence(team, member.userId);
    expect(expired.shareOnlinePresence).toBe(true);
    await expectOnline(team, owner.cookie, []);
    await expectOnline(team, member.cookie, []);
    expect((await apiRequest(me, "/me", { cookie: member.cookie })).status).toBe(200);
    expect(await storedPresence(team, member.userId)).toEqual(expired);

    const databaseTime = async () =>
      (
        await db.$queryRaw<{ now: Date }[]>`
      SELECT clock_timestamp()::timestamptz(3) AS now
    `
      )[0]!.now.getTime();
    const before = await databaseTime();
    expect((await updatePresence(team, member.cookie, "POST", { membershipVersion })).status).toBe(
      204,
    );
    const after = await databaseTime();
    const expiry = (await storedPresence(team, member.userId)).onlineUntil!.getTime();
    expect(expiry).toBeGreaterThanOrEqual(before + 300_000);
    expect(expiry).toBeLessThanOrEqual(after + 300_000);
    await expectOnline(team, owner.cookie, [{ userId: member.userId, name: "Team member" }]);
  });

  it("keeps a later expiry when a delayed signal arrives", async () => {
    const { member, team, membershipVersion } = await fixture();
    await updatePresence(team, member.cookie, "PATCH", {
      membershipVersion,
      shareOnlinePresence: true,
    });
    await db.$executeRaw`
      UPDATE "WorkspaceMember" SET "onlineUntil" = clock_timestamp() + INTERVAL '6 minutes'
      WHERE "workspaceId" = ${team}::uuid AND "userId" = ${member.userId}::uuid
    `;
    const later = await storedPresence(team, member.userId);
    expect((await updatePresence(team, member.cookie, "POST", { membershipVersion })).status).toBe(
      204,
    );
    expect(await storedPresence(team, member.userId)).toEqual(later);
  });

  it("requires a current session and Team membership and rejects Personal and cross-Team access", async () => {
    const { owner, member, team, membershipVersion } = await fixture();
    const other = await createSignedInUser(db, "outsider@example.com");
    const otherTeam = await createTeamWorkspace(db, other.userId);
    const personal = await db.workspace.findFirstOrThrow({
      where: { ownerId: member.userId, type: "PERSONAL" },
      select: { id: true },
    });
    expect((await online(team)).status).toBe(401);
    expect((await updatePresence(team, undefined, "POST", { membershipVersion })).status).toBe(401);
    expect((await online(team, other.cookie)).status).toBe(404);
    for (const id of [otherTeam, personal.id]) {
      expect((await preference(id, member.cookie)).status).toBe(404);
      expect((await online(id, member.cookie)).status).toBe(404);
      expect((await updatePresence(id, member.cookie, "POST", { membershipVersion })).status).toBe(
        404,
      );
      expect(
        (
          await updatePresence(id, member.cookie, "PATCH", {
            membershipVersion,
            shareOnlinePresence: true,
          })
        ).status,
      ).toBe(404);
    }
    expect(
      (
        await updatePresence(team, member.cookie, "POST", {
          membershipVersion,
          userId: owner.userId,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await updatePresence(team, owner.cookie, "PATCH", {
          membershipVersion,
          shareOnlinePresence: true,
          userId: member.userId,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await updatePresence(
          team,
          member.cookie,
          "POST",
          { membershipVersion },
          "https://other.example.com",
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await updatePresence(team, member.cookie, "PATCH", {
          membershipVersion,
          shareOnlinePresence: true,
        })
      ).status,
    ).toBe(200);
    const departure = await apiRequest(leaveTeam, `/workspaces/${team}/members/self`, {
      method: "DELETE",
      params: { id: team },
      cookie: member.cookie,
      headers: jsonHeaders,
      body: JSON.stringify({ membershipVersion }),
    });
    expect(departure.status).toBe(200);
    await expectOnline(team, owner.cookie, []);
    expect((await online(team, member.cookie)).status).toBe(404);
    expect((await updatePresence(team, member.cookie, "POST", { membershipVersion })).status).toBe(
      404,
    );

    await db.workspaceMember.createMany({
      data: { workspaceId: team, userId: member.userId, role: "MEMBER" },
    });
    await expectOnline(team, owner.cookie, []);
    expect((await updatePresence(team, member.cookie, "POST", { membershipVersion })).status).toBe(
      409,
    );
    expect(
      (
        await updatePresence(team, member.cookie, "PATCH", {
          membershipVersion,
          shareOnlinePresence: true,
        })
      ).status,
    ).toBe(409);
    expect(await storedPresence(team, member.userId)).toMatchObject({
      shareOnlinePresence: false,
      onlineUntil: null,
    });
  });
});

function lastActive(id: string, cookie: string, body?: object, origin = jsonHeaders.origin) {
  return apiRequest(body ? patchLastActive : getLastActive, `/workspaces/${id}/last-active`, {
    params: { id },
    cookie,
    ...(body && {
      method: "PATCH",
      body: JSON.stringify(body),
      headers: { ...jsonHeaders, origin },
    }),
  });
}

function saved(workspaceId: string, userId: string) {
  return db.workspaceMember.findUniqueOrThrow({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: {
      shareLastActive: true,
      lastActiveHour: true,
      onlineUntil: true,
      shareOnlinePresence: true,
      shareWorkStatus: true,
      membershipVersion: true,
    },
  });
}

describe("Team last active", () => {
  const client: { query(config: QueryConfig): Promise<QueryResult> } = Client.prototype;
  const run = client.query;
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function fixActivityClock(instant: Date) {
    vi.spyOn(client, "query").mockImplementation(function (
      this: Client,
      config,
      ...rest: unknown[]
    ) {
      if (config.text?.includes('"lastActiveHour"')) {
        config = {
          ...config,
          text: config.text.replaceAll(
            "statement_timestamp()",
            `timestamptz '${instant.toISOString()}'`,
          ),
        };
      }
      return Reflect.apply(run, this, [config, ...rest]);
    });
  }

  it.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])(
    "records only permitted fields with online %s and last active %s",
    async (shareOnlinePresence, shareLastActive) => {
      const { team, member, owner, membershipVersion } = await fixture();
      const { cookie, userId } = member;
      expect(await (await lastActive(team, cookie)).json()).toEqual({
        data: { shareLastActive: false, membershipVersion },
      });
      expect(await saved(team, userId)).toMatchObject({
        shareLastActive: false,
        lastActiveHour: null,
      });
      const other = await createTeamWorkspace(db, userId);
      const otherBefore = await saved(other, userId);
      const version = { membershipVersion };
      if (shareOnlinePresence) {
        expect(
          (await updatePresence(team, cookie, "PATCH", { ...version, shareOnlinePresence })).status,
        ).toBe(200);
        await db.workspaceMember.update({
          where: { workspaceId_userId: { workspaceId: team, userId } },
          data: { onlineUntil: new Date("2024-06-07T08:13:00Z") },
        });
      }
      const before = await saved(team, userId);
      if (shareLastActive) {
        expect(
          await (await lastActive(team, cookie, { ...version, shareLastActive })).json(),
        ).toEqual({ data: { shareLastActive } });
      }
      expect(await saved(team, userId)).toEqual({ ...before, shareLastActive });
      fixActivityClock(new Date("2025-02-01T04:59:59Z"));
      const signal = () => updatePresence(team, cookie, "POST", version);
      expect((await signal()).status).toBe(204);
      const current = await saved(team, userId);
      expect(current).toMatchObject({
        shareLastActive,
        shareOnlinePresence,
        shareWorkStatus: false,
      });
      expect(current.onlineUntil).toEqual(shareOnlinePresence ? expect.any(Date) : null);
      await expectOnline(
        team,
        owner.cookie,
        shareOnlinePresence ? [{ userId, name: "Team member" }] : [],
      );
      expect(current.lastActiveHour).toEqual(
        shareLastActive ? new Date("2025-02-01T04:00:00Z") : null,
      );
      const result = await apiRequest(overview, `/workspaces/${team}/team-overview`, {
        params: { id: team },
        cookie: owner.cookie,
      });
      expect((await result.json()).data).toContainEqual({
        userId,
        name: "Team member",
        role: "MEMBER",
        isYou: false,
        online: shareOnlinePresence || null,
        lastActive: shareLastActive ? "last_hour" : null,
        workStatus: null,
        project: null,
      });
      expect(await saved(other, userId)).toEqual(otherBefore);
      expect((await saved(team, owner.userId)).lastActiveHour).toBeNull();
      if (shareLastActive) {
        expect((await lastActive(team, cookie, { ...version, shareLastActive: true })).status).toBe(
          200,
        );
        expect(await saved(team, userId)).toEqual(current);
        expect(
          (await lastActive(team, cookie, { ...version, shareLastActive: false })).status,
        ).toBe(200);
        expect(await saved(team, userId)).toEqual({
          ...current,
          shareLastActive: false,
          lastActiveHour: null,
        });
      }
    },
  );

  it("writes the hour once and advances it on the next signal only in this Team", async () => {
    const { team, member, membershipVersion } = await fixture();
    const { cookie, userId } = member;
    const other = await createTeamWorkspace(db, userId);
    await db.workspaceMember.updateMany({
      where: { userId, workspaceId: { in: [team, other] } },
      data: { shareLastActive: true },
    });
    await db.$executeRaw`
      UPDATE "WorkspaceMember" SET "lastActiveHour" = timestamptz '2025-02-01T03:00:00Z'
      WHERE "workspaceId" = ${team}::uuid AND "userId" = ${userId}::uuid
    `;
    const version = async () =>
      (
        await db.$queryRaw<{ version: string }[]>`
      SELECT xmin::text AS version FROM "WorkspaceMember"
      WHERE "workspaceId" = ${team}::uuid AND "userId" = ${userId}::uuid
    `
      )[0]!.version;
    fixActivityClock(new Date("2025-02-01T04:00:00Z"));
    const before = await version();
    const signal = () => updatePresence(team, cookie, "POST", { membershipVersion });
    expect((await signal()).status).toBe(204);
    const after = await version();
    expect(after).not.toBe(before);
    expect((await signal()).status).toBe(204);
    expect(await version()).toBe(after);
    expect((await saved(other, userId)).lastActiveHour).toBeNull();
  });

  it("uses the complete saved UTC hour at each range boundary", async () => {
    const { team, member } = await fixture();
    const where = { workspaceId_userId: { workspaceId: team, userId: member.userId } };
    const now = new Date("2024-11-03T08:00:00Z");
    const instant = new Date(now);
    fixActivityClock(instant);
    for (const [hours, before, at] of [
      [0, null, "last_hour"],
      [1, "last_hour", "last_24_hours"],
      [24, "last_24_hours", "last_7_days"],
      [168, "last_7_days", null],
      [169, null, "older"],
    ] as const) {
      await db.workspaceMember.update({
        where,
        data: {
          shareLastActive: true,
          lastActiveHour: new Date(now.getTime() - hours * 3600000),
        },
      });
      for (const [seconds, expected] of [
        [-1, before],
        [0, at],
      ] as const) {
        instant.setTime(now.getTime() + seconds * 1000);
        const result = await apiRequest(overview, `/workspaces/${team}/team-overview`, {
          params: { id: team },
          cookie: member.cookie,
        });
        expect((await result.json()).data).toContainEqual(
          expect.objectContaining({ userId: member.userId, lastActive: expected }),
        );
      }
    }
  });

  it("rejects unapproved and partial hours in SQL and allows former server writes", async () => {
    const { team, member, membershipVersion } = await fixture();
    const key = Prisma.sql`"workspaceId" = ${team}::uuid AND "userId" = ${member.userId}::uuid
      AND "membershipVersion" IS NOT DISTINCT FROM ${membershipVersion}::uuid`;
    const hour = new Date("2024-06-07T08:00:00Z");
    for (const [consent, time, check] of [
      [false, hour, "consent"],
      [true, new Date(hour.getTime() + 1), "hour"],
      [true, "infinity", "hour"],
    ] as const) {
      await expect(db.$executeRaw`
        UPDATE "WorkspaceMember" SET "shareLastActive"=${consent}, "lastActiveHour"=${time}::timestamptz WHERE ${key}
      `).rejects.toMatchObject({
        code: "P2010",
        meta: {
          driverAdapterError: {
            cause: {
              code: "23514",
              message: expect.stringContaining("WorkspaceMember_lastActive_" + check),
            },
          },
        },
      });
    }
    await db.$executeRaw`UPDATE "WorkspaceMember" SET "shareLastActive"=true, "lastActiveHour"=${hour} WHERE ${key}`;
    for (const enabled of [true, false]) {
      expect(
        await db.$executeRaw`
        UPDATE "WorkspaceMember" SET "shareOnlinePresence"=${enabled},
          "onlineUntil"=CASE WHEN ${enabled} THEN clock_timestamp() + INTERVAL '5 minutes' ELSE NULL END
        WHERE ${key}
      `,
      ).toBe(1);
      expect(
        await db.$executeRaw`
        UPDATE "WorkspaceMember" SET "onlineUntil"=clock_timestamp() + INTERVAL '5 minutes'
        WHERE ${key} AND "shareOnlinePresence"
      `,
      ).toBe(enabled ? 1 : 0);
      expect(await saved(team, member.userId)).toMatchObject({
        shareLastActive: true,
        lastActiveHour: hour,
      });
    }
  });

  it("keeps the saved hour out of preferences, activity, errors, headers and request logs", async () => {
    const { team, member, membershipVersion } = await fixture();
    const { cookie, userId } = member;
    const hour = new Date("2024-06-07T08:00:00Z");
    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: team, userId } },
      data: { shareLastActive: true, lastActiveHour: hour },
    });
    const body = { shareLastActive: true, membershipVersion };
    const logs = captureLogs();
    try {
      const responses = [
        [await lastActive(team, cookie), 200],
        [await lastActive(team, cookie, body), 200],
        [await lastActive(team, cookie, body, "http://localhost:3001"), 403],
        [await lastActive(team, cookie, { ...body, userId }), 400],
        [await lastActive(team, cookie, { ...body, lastActiveHour: hour }), 400],
        [await lastActive(team, cookie, { ...body, membershipVersion: randomUUID() }), 409],
        [await preference(team, cookie), 200],
        [
          await updatePresence(team, cookie, "PATCH", {
            membershipVersion,
            shareOnlinePresence: false,
          }),
          200,
        ],
        [await online(team, cookie), 200],
        [
          await apiRequest(overview, `/workspaces/${team}/team-overview`, {
            params: { id: team },
            cookie,
          }),
          200,
        ],
        [await updatePresence(team, cookie, "POST", { membershipVersion }), 204],
      ] as const;
      expect(await responses[0][0].clone().json()).toEqual({ data: body });
      const savedHour = (await saved(team, userId)).lastActiveHour!;
      const secrets = [hour, savedHour].flatMap((value) => [
        value.toISOString().slice(0, 16),
        value.getTime().toString(),
        value.toUTCString(),
      ]);
      for (const [response, status] of responses) {
        expect(response.status).toBe(status);
        expect(response.headers.get("cache-control")).toBe("no-store");
        const output = JSON.stringify([...response.headers]) + (await response.text());
        expect(output).not.toContain("lastActiveHour");
        for (const secret of secrets) expect(output).not.toContain(secret);
      }
      expect(logs.text()).not.toMatch(/api.request|lastActiveHour/);
      for (const secret of secrets) expect(logs.text()).not.toContain(secret);
    } finally {
      logs.restore();
    }
  });

  const orders: ("signal" | "disable" | "enable" | "offline")[][] = [
    ["signal", "disable"],
    ["disable", "signal"],
    ["signal", "disable", "enable"],
    ["offline", "signal"],
  ];
  it.each(orders.map((order) => ({ order })))("checks consent for $order", async ({ order }) => {
    const { team, member, membershipVersion } = await fixture();
    const { cookie, userId } = member;
    const change = (shareLastActive: boolean) =>
      lastActive(team, cookie, { membershipVersion, shareLastActive });
    const online = (shareOnlinePresence: boolean) =>
      updatePresence(team, cookie, "PATCH", { membershipVersion, shareOnlinePresence });
    expect((await change(true)).status).toBe(200);
    if (order.includes("enable") || order.includes("offline"))
      expect((await online(true)).status).toBe(200);
    const writes = {
      signal: () => updatePresence(team, cookie, "POST", { membershipVersion }),
      disable: () => change(false),
      enable: () => change(true),
      offline: () => online(false),
    };
    const requests: Promise<Response>[] = [];
    // Queue all writes on the same row while both preferences stay unchanged.
    await db.$transaction(async (tx) => {
      const [holder] = await tx.$queryRaw<{ pid: number }[]>`
        SELECT pg_backend_pid() AS pid FROM "WorkspaceMember"
        WHERE "workspaceId" = ${team}::uuid AND "userId" = ${userId}::uuid FOR UPDATE
      `;
      let blocker = holder!.pid;
      for (const action of order) {
        requests.push(writes[action]());
        let waiter: number | undefined;
        await expect
          .poll(
            async () => {
              const [row] = await db.$queryRaw<{ pid: number }[]>`
            SELECT pid FROM pg_stat_activity WHERE ${blocker}::integer = ANY(pg_blocking_pids(pid))
          `;
              waiter = row?.pid;
              return waiter;
            },
            { interval: 20, timeout: 2000 },
          )
          .toBeDefined();
        blocker = waiter!;
      }
    });
    expect((await Promise.all(requests)).map((r) => r.status)).toEqual(
      order.map((action) => (action === "signal" ? 204 : 200)),
    );
    if (order.includes("offline")) {
      expect(await saved(team, userId)).toMatchObject({
        shareOnlinePresence: false,
        onlineUntil: null,
        lastActiveHour: expect.any(Date),
      });
      return;
    }
    const enableAgain = order.includes("enable");
    expect(await saved(team, userId)).toMatchObject({
      shareLastActive: enableAgain,
      lastActiveHour: null,
    });
    if (enableAgain) {
      const result = await apiRequest(overview, `/workspaces/${team}/team-overview`, {
        params: { id: team },
        cookie,
      });
      expect((await result.json()).data).toContainEqual(
        expect.objectContaining({ userId, online: true, lastActive: null }),
      );
    }
  });

  it("discards consent on removal and rejects old tabs even after a new opt-in", async () => {
    const { team, member, owner, membershipVersion } = await fixture();
    const { cookie, userId } = member;
    const body = { membershipVersion, shareLastActive: true };
    expect((await lastActive(team, cookie, body)).status).toBe(200);
    expect((await updatePresence(team, cookie, "POST", { membershipVersion })).status).toBe(204);
    expect((await saved(team, userId)).lastActiveHour).not.toBeNull();
    // Pause a signal between its membership read and the actual UPDATE.
    let rejoined = false;

    vi.spyOn(client, "query").mockImplementation(async function (
      this: Client,
      config,
      ...rest: unknown[]
    ) {
      if (config.text?.includes('SET "lastActiveHour"')) {
        const removed = await apiRequest(remove, `/workspaces/${team}/members`, {
          method: "DELETE",
          params: { id: team },
          headers: jsonHeaders,
          cookie: owner.cookie,
          body: JSON.stringify({ userId, membershipVersion }),
        });
        expect(removed.status).toBe(200);
        expect((await lastActive(team, cookie)).status).toBe(404);
        expect((await lastActive(team, cookie, body)).status).toBe(404);
        const joined = await db.workspaceMember.create({
          data: { workspaceId: team, userId, role: "MEMBER" },
        });
        expect(joined).toMatchObject({ shareLastActive: false, lastActiveHour: null });
        expect((await lastActive(team, cookie, body)).status).toBe(409);
        expect(
          (await lastActive(team, cookie, { ...body, membershipVersion: joined.membershipVersion }))
            .status,
        ).toBe(200);
        rejoined = true;
      }
      return Reflect.apply(run, this, [config, ...rest]);
    });
    expect((await updatePresence(team, cookie, "POST", { membershipVersion })).status).toBe(204);
    expect(rejoined).toBe(true);
    expect((await updatePresence(team, cookie, "POST", { membershipVersion })).status).toBe(409);
    expect((await saved(team, userId)).lastActiveHour).toBeNull();
  });
});
