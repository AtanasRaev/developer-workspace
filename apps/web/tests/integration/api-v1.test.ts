import { randomUUID } from "node:crypto";
import { ErrorResponse, MeResponse, WorkspaceDetail, WorkspaceListItem } from "@devws/contracts";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PATCH as patchPreferences } from "@/app/api/v1/me/preferences/route";
import { GET as getMe } from "@/app/api/v1/me/route";
import { GET as getReady } from "@/app/api/v1/ready/route";
import {
  DELETE as removeMember,
  GET as getMembers,
  PATCH as transferOwnership,
} from "@/app/api/v1/workspaces/[id]/members/route";
import { DELETE as leaveTeam } from "@/app/api/v1/workspaces/[id]/members/self/route";
import { GET as listProjects } from "@/app/api/v1/workspaces/[id]/projects/route";
import { GET as getWorkspace } from "@/app/api/v1/workspaces/[id]/route";
import { GET as listWorkspaces, POST as createWorkspace } from "@/app/api/v1/workspaces/route";
import { getAuth } from "@/lib/auth";
import * as calendarRange from "@/lib/calendar-range";
import { readHistory } from "@/modules/herdr/history";
import { getDailyWork } from "@/modules/time-tracking/daily-work";
import { getFinanceHistory } from "@/modules/finance/finance-history";
import { getTimeSummary } from "@/modules/time-tracking/summary";
import { searchWorkHistory } from "@/modules/time-tracking/work-history";
import { requireAuth } from "@/modules/workspaces/authorization";
import { getDb } from "@/lib/db";
import { uuidv7 } from "@/lib/uuidv7";
import { apiRequest } from "../setup/api-request";
import { BASE_URL, SESSION_COOKIE } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import {
  cookieHeaders,
  createSignedInUser,
  createTeamWorkspace,
  type TestUser,
} from "../setup/users";

const db = getDb();
const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  await resetTestDatabase(db);
});

afterAll(async () => {
  await db.$disconnect();
});

function expectCommonHeaders(res: Response): void {
  expect(res.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
  expect(res.headers.get("cache-control")).toBe("no-store");
}

async function errorBody(res: Response): Promise<ErrorResponse["error"]> {
  const body = ErrorResponse.strict().parse(await res.json());
  expect(body.error.requestId).toBe(res.headers.get("x-request-id"));
  return body.error;
}

describe("GET /api/v1/workspaces/{id}/members", () => {
  function list(id: string, cookie?: string, query = "", headers: Record<string, string> = {}) {
    return apiRequest(getMembers, `/workspaces/${id}/members${query}`, {
      cookie,
      params: { id },
      headers,
    });
  }

  it("lists only the owner's Team members with scoped pagination and limited fields", async () => {
    const owner = await createSignedInUser(db, "owner@example.com", "Team owner");
    const member = await createSignedInUser(db, "member@example.com", "Team member");
    const outsider = await createSignedInUser(db, "outsider@example.com", "Other user");
    const teamId = await createTeamWorkspace(db, owner.userId, [
      { userId: member.userId, role: "MEMBER" },
    ]);

    const first = await list(teamId, owner.cookie, "?limit=1");
    expect(first.status).toBe(200);
    expectCommonHeaders(first);
    const firstPage = await first.json();
    expect(firstPage.data).toEqual([
      {
        userId: owner.userId,
        name: "Team owner",
        role: "OWNER",
        membershipVersion: expect.any(String),
      },
    ]);
    expect(firstPage.pagination.nextCursor).toEqual(expect.any(String));

    const next = await list(teamId, owner.cookie, `?cursor=${firstPage.pagination.nextCursor}`);
    expect(next.status).toBe(200);
    expect(await next.json()).toEqual({
      data: [
        {
          userId: member.userId,
          name: "Team member",
          role: "MEMBER",
          membershipVersion: expect.any(String),
        },
      ],
      pagination: { nextCursor: null },
    });

    const outsideCursor = Buffer.from(outsider.userId).toString("base64url");
    expect(
      await errorBody(await list(teamId, owner.cookie, `?cursor=${outsideCursor}`)),
    ).toMatchObject({
      code: "VALIDATION_ERROR",
    });
    await db.workspaceMember.delete({
      where: { workspaceId_userId: { workspaceId: teamId, userId: owner.userId } },
    });
    expect((await list(teamId, owner.cookie)).status).toBe(404);
  });

  it("denies Personal, non-owner, anonymous and bearer access", async () => {
    const owner = await createSignedInUser(db, "owner@example.com");
    const admin = await createSignedInUser(db, "admin@example.com");
    const outsider = await createSignedInUser(db, "outsider@example.com");
    const teamId = await createTeamWorkspace(db, owner.userId, [
      { userId: admin.userId, role: "ADMIN" },
    ]);
    const personal = await db.workspace.findFirstOrThrow({
      where: { type: "PERSONAL", ownerId: owner.userId },
    });
    expect((await list(teamId)).status).toBe(401);
    expect((await list(teamId, undefined, "", { authorization: "Bearer example" })).status).toBe(
      401,
    );
    expect(
      await errorBody(await list(teamId, owner.cookie, "", { authorization: "Bearer example" })),
    ).toMatchObject({
      code: "VALIDATION_ERROR",
      details: [{ path: [], code: "mixed_credentials" }],
    });
    expect((await list(teamId, outsider.cookie)).status).toBe(404);
    expect((await list(personal.id, owner.cookie)).status).toBe(404);
    expect((await list(teamId, admin.cookie)).status).toBe(403);
    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: teamId, userId: admin.userId } },
      data: { role: "OWNER" },
    });
    expect((await list(teamId, admin.cookie)).status).toBe(404);
  });
});

describe("DELETE /api/v1/workspaces/{id}/members", () => {
  it("removes only the selected Member and rejects unauthorized, protected and stale requests", async () => {
    const owner = await createSignedInUser(db, "owner@example.com");
    const member = await createSignedInUser(db, "member@example.com");
    const admin = await createSignedInUser(db, "admin@example.com");
    const outsider = await createSignedInUser(db, "outsider@example.com");
    const team = await createTeamWorkspace(db, owner.userId, [
      { userId: member.userId, role: "MEMBER" },
      { userId: admin.userId, role: "ADMIN" },
    ]);
    const otherTeam = await createTeamWorkspace(db, outsider.userId, [
      { userId: member.userId, role: "MEMBER" },
      { userId: owner.userId, role: "ADMIN" },
    ]);
    const personal = await db.workspace.findFirstOrThrow({
      where: { ownerId: member.userId, type: "PERSONAL" },
    });
    const target = async (userId: string, workspaceId = team) => ({
      userId,
      membershipVersion: (
        await db.workspaceMember.findUniqueOrThrow({
          where: { workspaceId_userId: { workspaceId, userId } },
        })
      ).membershipVersion,
    });
    const input = await target(member.userId);
    expect(input.membershipVersion).toEqual(expect.any(String));
    const { createdAt } = await db.workspaceMember.findUniqueOrThrow({
      where: { workspaceId_userId: { workspaceId: team, userId: member.userId } },
    });
    function remove(id: string, body: object, cookie?: string, origin = "http://localhost:3000") {
      return apiRequest(removeMember, `/workspaces/${id}/members`, {
        method: "DELETE",
        params: { id },
        cookie,
        headers: { origin, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    }
    function read(id: string, cookie: string) {
      return apiRequest(getWorkspace, `/workspaces/${id}`, { params: { id }, cookie });
    }

    expect((await remove(team, input)).status).toBe(401);
    expect((await remove(team, input, owner.cookie, "https://example.com")).status).toBe(403);
    expect((await remove(team, input, outsider.cookie)).status).toBe(404);
    expect((await remove(team, input, admin.cookie)).status).toBe(403);
    expect((await remove(team, input, member.cookie)).status).toBe(403);
    expect(
      (await remove(otherTeam, await target(member.userId, otherTeam), owner.cookie)).status,
    ).toBe(403);
    expect((await remove(personal.id, input, member.cookie)).status).toBe(404);
    expect((await remove(team, await target(owner.userId), owner.cookie)).status).toBe(409);
    expect((await remove(team, await target(admin.userId), owner.cookie)).status).toBe(409);
    expect((await read(team, member.cookie)).status).toBe(200);

    const attempts = await Promise.all([
      remove(team, input, owner.cookie),
      remove(team, input, owner.cookie),
    ]);
    expect(attempts.map(({ status }) => status).sort()).toEqual([200, 409]);
    const success = attempts.find(({ status }) => status === 200)!;
    expect(await success.json()).toEqual({ data: { userId: member.userId } });
    expect((await read(team, member.cookie)).status).toBe(404);
    expect((await read(otherTeam, member.cookie)).status).toBe(200);
    expect((await read(personal.id, member.cookie)).status).toBe(200);

    // Rejoining creates a fresh membership. The previous request cannot remove it.
    await db.workspaceMember.create({
      data: {
        workspaceId: team,
        userId: member.userId,
        role: "MEMBER",
        createdAt,
      },
    });
    const replacement = await target(member.userId);
    expect(replacement.membershipVersion).toEqual(expect.any(String));
    expect(replacement.membershipVersion).not.toBe(input.membershipVersion);
    expect((await remove(team, input, owner.cookie)).status).toBe(409);
    expect((await read(team, member.cookie)).status).toBe(200);

    // The rollout does not backfill old rows. Owners can still remove a legacy member.
    const legacy = { userId: member.userId, membershipVersion: null };
    expect((await remove(team, legacy, owner.cookie)).status).toBe(409);
    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: team, userId: member.userId } },
      data: { membershipVersion: null },
    });
    expect((await remove(team, legacy, owner.cookie)).status).toBe(200);
    expect((await read(team, member.cookie)).status).toBe(404);
  });
});

describe("Team membership changes", () => {
  async function fixture() {
    const owner = await createSignedInUser(db, "owner@example.com");
    const member = await createSignedInUser(db, "member@example.com");
    const outsider = await createSignedInUser(db, "outsider@example.com");
    const team = await createTeamWorkspace(db, owner.userId, [
      { userId: member.userId, role: "MEMBER" },
    ]);
    const otherTeam = await createTeamWorkspace(db, outsider.userId, [
      { userId: member.userId, role: "MEMBER" },
    ]);
    const target = async (userId: string, workspaceId = team) => ({
      userId,
      membershipVersion: (
        await db.workspaceMember.findUniqueOrThrow({
          where: { workspaceId_userId: { workspaceId, userId } },
        })
      ).membershipVersion,
    });
    function mutate(
      action: "leave" | "transfer" | "remove",
      body: object,
      user: TestUser = owner,
      id = team,
    ) {
      const handler =
        action === "leave" ? leaveTeam : action === "transfer" ? transferOwnership : removeMember;
      return apiRequest(handler, `/workspaces/${id}/members${action === "leave" ? "/self" : ""}`, {
        method: action === "transfer" ? "PATCH" : "DELETE",
        params: { id },
        cookie: user.cookie,
        headers: { origin: "http://localhost:3000", "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    }
    const memberships = () =>
      db.workspaceMember.findMany({
        where: { workspaceId: team },
        select: { userId: true, role: true },
      });
    return { owner, member, outsider, team, otherTeam, target, mutate, memberships };
  }

  it("transfers ownership atomically, then lets the former Owner leave as a Member", async () => {
    const { owner, member, team, target, mutate, memberships } = await fixture();
    const previousOwner = await target(owner.userId);
    expect(
      (await mutate("leave", { membershipVersion: previousOwner.membershipVersion })).status,
    ).toBe(409);
    expect((await mutate("remove", previousOwner)).status).toBe(409);

    const result = await mutate("transfer", await target(member.userId));
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ data: { ownerId: member.userId } });
    expect(await db.workspace.findUniqueOrThrow({ where: { id: team } })).toMatchObject({
      ownerId: member.userId,
    });
    expect(await memberships()).toEqual(
      expect.arrayContaining([
        { userId: owner.userId, role: "MEMBER" },
        { userId: member.userId, role: "OWNER" },
      ]),
    );
    expect((await mutate("remove", await target(member.userId))).status).toBe(403);
    expect(
      (await mutate("leave", { membershipVersion: previousOwner.membershipVersion })).status,
    ).toBe(409);

    const workspaces = await apiRequest(listWorkspaces, "/workspaces", { cookie: owner.cookie });
    const formerOwner = await target(owner.userId);
    expect((await workspaces.json()).data).toContainEqual(
      expect.objectContaining({
        id: team,
        role: "MEMBER",
        membershipVersion: formerOwner.membershipVersion,
      }),
    );
    expect(
      (await mutate("leave", { membershipVersion: formerOwner.membershipVersion })).status,
    ).toBe(200);
    expect(await memberships()).toEqual([{ userId: member.userId, role: "OWNER" }]);
    expect(await db.workspace.count({ where: { ownerId: owner.userId, type: "PERSONAL" } })).toBe(
      1,
    );
  });

  it("rejects invalid and cross-Team targets and leaves only the selected Team", async () => {
    const { member, outsider, team, otherTeam, target, mutate, memberships } = await fixture();
    const input = await target(member.userId);
    const wrongTeam = await target(member.userId, otherTeam);
    const personal = await db.workspace.findFirstOrThrow({
      where: { ownerId: member.userId, type: "PERSONAL" },
    });
    expect((await mutate("transfer", { ...input, userId: "invalid" })).status).toBe(400);
    expect((await mutate("transfer", input, member)).status).toBe(403);
    expect((await mutate("transfer", input, outsider)).status).toBe(404);
    expect(
      (await mutate("transfer", { userId: outsider.userId, membershipVersion: null })).status,
    ).toBe(409);
    expect((await mutate("transfer", wrongTeam)).status).toBe(409);
    expect((await mutate("leave", { membershipVersion: null }, member, personal.id)).status).toBe(
      404,
    );
    expect((await mutate("leave", input, member)).status).toBe(400);
    expect(
      (await mutate("leave", { membershipVersion: wrongTeam.membershipVersion }, member)).status,
    ).toBe(409);

    const leave = await mutate(
      "leave",
      { membershipVersion: input.membershipVersion },
      member,
      team,
    );
    expect(leave.status).toBe(200);
    expect(await leave.json()).toEqual({ data: { userId: member.userId } });
    expect(await memberships()).toHaveLength(1);
    expect(await target(member.userId, otherTeam)).toEqual(wrongTeam);
    expect(
      (await mutate("leave", { membershipVersion: input.membershipVersion }, member)).status,
    ).toBe(404);
  });

  it.each(["leave", "remove", "transfer"] as const)(
    "has one winner when a transfer competes with %s",
    async (competingAction) => {
      const { owner, member, outsider, team, target, mutate, memberships } = await fixture();
      const input = await target(member.userId);
      const competing =
        competingAction === "transfer"
          ? await db.workspaceMember.create({
              data: { workspaceId: team, userId: outsider.userId, role: "MEMBER" },
            })
          : input;
      const competingInput = {
        userId: competing.userId,
        membershipVersion: competing.membershipVersion,
      };
      const [transfer, other] = await Promise.all([
        mutate("transfer", input),
        mutate(
          competingAction,
          competingAction === "leave"
            ? { membershipVersion: input.membershipVersion }
            : competingInput,
          competingAction === "leave" ? member : owner,
        ),
      ]);
      expect([transfer, other].filter((res) => res.status === 200)).toHaveLength(1);
      expect([transfer, other].find((res) => res.status !== 200)?.status).toBeOneOf([
        403, 404, 409,
      ]);
      const { ownerId } = await db.workspace.findUniqueOrThrow({ where: { id: team } });
      expect((await memberships()).filter(({ role }) => role === "OWNER")).toEqual([
        { userId: ownerId, role: "OWNER" },
      ]);
      expect(ownerId).toBe(
        transfer.ok
          ? member.userId
          : competingAction === "transfer"
            ? outsider.userId
            : owner.userId,
      );
    },
  );

  it("rejects a stale leave after a Member rejoins", async () => {
    const { member, team, target, mutate } = await fixture();
    const { membershipVersion } = await target(member.userId);
    expect((await mutate("leave", { membershipVersion }, member)).status).toBe(200);
    await db.workspaceMember.create({
      data: { workspaceId: team, userId: member.userId, role: "MEMBER" },
    });
    expect((await mutate("leave", { membershipVersion }, member)).status).toBe(409);
    expect((await target(member.userId)).membershipVersion).not.toBe(membershipVersion);
    expect((await mutate("leave", { membershipVersion: randomUUID() }, member)).status).toBe(409);
  });
});

describe("POST /api/v1/workspaces", () => {
  const input = { name: "  Release team  ", creationKey: "01890000-0000-7000-8000-0000000000de" };

  function create(cookie?: string, headers: Record<string, string> = {}, body: object = input) {
    return apiRequest(createWorkspace, "/workspaces", {
      method: "POST",
      cookie,
      headers: { origin: "http://localhost:3000", "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });
  }

  it("creates one Team with an OWNER membership per caller and key, even on concurrent retries", async () => {
    const owner = await createSignedInUser(db, "owner@example.com");
    const other = await createSignedInUser(db, "second@example.com");

    const responses = await Promise.all([create(owner.cookie), create(owner.cookie)]);
    expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
    const created = responses.find(({ status }) => status === 201)!;
    const team = WorkspaceDetail.parse((await created.json()).data);
    expect(team).toMatchObject({
      name: "Release team",
      type: "TEAM",
      role: "OWNER",
      ownerId: owner.userId,
    });
    expect(
      await db.workspaceMember.findMany({
        where: { workspaceId: team.id },
        select: { userId: true, role: true },
      }),
    ).toEqual([{ userId: owner.userId, role: "OWNER" }]);
    expect(await db.workspace.count({ where: { ownerId: owner.userId, type: "PERSONAL" } })).toBe(
      1,
    );
    expect(await db.workspace.count({ where: { ownerId: owner.userId, type: "TEAM" } })).toBe(1);
    const params = { id: team.id };
    expect(
      (await apiRequest(getWorkspace, `/workspaces/${team.id}`, { cookie: other.cookie, params }))
        .status,
    ).toBe(404);
    const teamProjects = await apiRequest(listProjects, `/workspaces/${team.id}/projects`, {
      cookie: owner.cookie,
      params,
    });
    expect(teamProjects.status).toBe(200);
    expect((await teamProjects.json()).data).toEqual([]);
    expect((await create(other.cookie)).status).toBe(201);
    const ownerList = await apiRequest(listWorkspaces, "/workspaces", { cookie: owner.cookie });
    expect((await ownerList.json()).data).toEqual([
      expect.objectContaining({ type: "PERSONAL", role: "OWNER" }),
      expect.objectContaining({ id: team.id, name: team.name, type: "TEAM", role: "OWNER" }),
    ]);
  });

  it("rejects unauthenticated, forged origin, and invalid input before creating a Team", async () => {
    const owner = await createSignedInUser(db, "owner@example.com");
    expect((await create()).status).toBe(401);
    expect((await create(undefined, { authorization: "Bearer test-only-token" })).status).toBe(401);
    expect((await create(owner.cookie, { origin: "https://invalid.example" })).status).toBe(403);
    expect((await create(owner.cookie, {}, { ...input, type: "PERSONAL" })).status).toBe(400);
    expect((await create(owner.cookie, {}, { ...input, name: "bad\u0000name" })).status).toBe(400);
    expect(await db.workspace.count({ where: { type: "TEAM" } })).toBe(0);
  });
});

describe("GET /api/v1/me", () => {
  it("returns 401 UNAUTHENTICATED without a session", async () => {
    const res = await apiRequest(getMe, "/me");
    expect(res.status).toBe(401);
    expectCommonHeaders(res);
    expect((await errorBody(res)).code).toBe("UNAUTHENTICATED");
  });

  it("returns the user and the preferences with exactly the documented keys", async () => {
    const user = await createSignedInUser(db, "owner@example.com", "Owner");
    const res = await apiRequest(getMe, "/me", { cookie: user.cookie });
    expect(res.status).toBe(200);
    expectCommonHeaders(res);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(["data"]);
    const data = MeResponse.strict()
      .extend({
        user: MeResponse.shape.user.strict(),
        preferences: MeResponse.shape.preferences.strict(),
      })
      .parse(body.data);
    expect(data.user).toMatchObject({ id: user.userId, email: "owner@example.com", name: "Owner" });
    expect(data.preferences).toEqual({ timezone: "UTC", currency: "EUR", appearance: "SYSTEM" });
    expect(JSON.stringify(body)).not.toMatch(/password|emailVerified|token/i);
  });
});

describe("PATCH /api/v1/me/preferences", () => {
  function patch(cookie: string | undefined, body: unknown, headers: Record<string, string> = {}) {
    return apiRequest(patchPreferences, "/me/preferences", {
      method: "PATCH",
      headers: { origin: BASE_URL, "content-type": "application/json", ...headers },
      cookie,
      body: JSON.stringify(body),
    });
  }

  it("requires a web session and exact Origin and rejects invalid settings without echoing them", async () => {
    const { cookie } = await createSignedInUser(db, "settings@example.com");
    const valid = { timezone: "Asia/Tokyo", currency: "JPY" };
    expect((await patch(undefined, valid)).status).toBe(401);
    expect((await patch(undefined, valid, { authorization: "Bearer example" })).status).toBe(401);
    expect((await patch(cookie, valid, { authorization: "Bearer example" })).status).toBe(400);
    expect((await patch(cookie, valid, { origin: BASE_URL + ".example.com" })).status).toBe(403);
    for (const timezone of [
      "+02:00",
      "EST",
      "GMT",
      "Unknown/Place",
      "",
      "Area/" + "a".repeat(60),
      "europe/sofia",
      "Europe/sofia",
      " UTC",
    ]) {
      const res = await patch(cookie, { timezone, currency: "JPY" });
      expect(res.status).toBe(400);
      const error = await errorBody(res);
      expect(error.code).toBe("VALIDATION_ERROR");
      if (timezone) expect(JSON.stringify(error)).not.toContain(timezone);
    }
    for (const body of [
      undefined,
      null,
      [],
      {},
      { userId: randomUUID(), ...valid },
      { currency: "BGN" },
      { currency: "eur" },
      { timezone: null },
    ]) {
      expect((await patch(cookie, body)).status).toBe(400);
    }
    const me = await apiRequest(getMe, "/me", { cookie });
    expect((await me.json()).data.preferences).toEqual({
      timezone: "UTC",
      currency: "EUR",
      appearance: "SYSTEM",
    });
  });

  it("rejects SystemV zones in any case and leaves the preference row unchanged", async () => {
    const { cookie, userId } = await createSignedInUser(db, "systemv@example.com");
    const read = () => db.userPreferences.findUniqueOrThrow({ where: { userId } });
    const before = await read();
    for (const timezone of ["Systemv/Est5edt", "SystemV/EST5EDT", "systemv/pst8"]) {
      expect((await patch(cookie, { timezone, currency: "JPY" })).status).toBe(400);
      expect(await read()).toEqual(before);
    }
  });

  it("refuses a zone when the server knows its spelling but the database does not", async () => {
    const { cookie } = await createSignedInUser(db, "zone@example.com");
    const missing = "Area/Missing";
    const calendar = calendarRange.localCalendar(new Date(), "UTC");
    Object.defineProperty(calendar.local, "timeZoneId", { value: missing });
    const check = vi.spyOn(calendarRange, "localCalendar").mockReturnValueOnce(calendar);
    try {
      const response = await patch(cookie, { timezone: missing });
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain(missing);
    } finally {
      check.mockRestore();
    }
  });

  it("updates only supplied fields for this account, even from two tabs, and reads old currencies", async () => {
    const { cookie, userId } = await createSignedInUser(db, "tabs@example.com");
    const other = await createSignedInUser(db, "other@example.com");
    await db.userPreferences.update({ where: { userId }, data: { currency: "BGN" } });
    const first = await patch(cookie, { timezone: "Europe/Sofia" });
    expectCommonHeaders(first);
    expect(await first.json()).toEqual({
      data: { timezone: "Europe/Sofia", currency: "BGN", appearance: "SYSTEM" },
    });
    const me = () => apiRequest(getMe, "/me", { cookie }).then((response) => response.json());
    expect((await me()).data.preferences.currency).toBe("BGN");
    const writes = await Promise.all([
      patch(cookie, { timezone: "America/New_York" }),
      patch(cookie, { currency: "USD" }),
    ]);
    expect(writes.map((r) => r.status)).toEqual([200, 200]);
    expect((await me()).data.preferences).toEqual({
      timezone: "America/New_York",
      currency: "USD",
      appearance: "SYSTEM",
    });
    const both = { timezone: "UTC", currency: "JPY" };
    expect(await (await patch(cookie, both)).json()).toEqual({
      data: { ...both, appearance: "SYSTEM" },
    });
    expect((await me()).data.preferences).toEqual({ ...both, appearance: "SYSTEM" });
    const untouched = await apiRequest(getMe, "/me", { cookie: other.cookie });
    expect((await untouched.json()).data.preferences).toEqual({
      timezone: "UTC",
      currency: "EUR",
      appearance: "SYSTEM",
    });
  });

  it("uses the saved zone on the next summary, daily work, finance and history reads", async () => {
    const { cookie, userId } = await createSignedInUser(db, "calendar@example.com");
    const { id } = await db.workspace.findFirstOrThrow({ where: { ownerId: userId } });
    const principal = await requireAuth(cookieHeaders(cookie));
    for (const timeZone of ["UTC", "Asia/Tokyo"]) {
      if (timeZone !== "UTC")
        expect((await patch(cookie, { timezone: timeZone })).status).toBe(200);
      expect(await getTimeSummary(principal, id, {})).toMatchObject({ timeZone });
      const dates = { from: "2026-03-01", to: "2026-03-31" };
      expect(await getDailyWork(principal, id, dates)).toMatchObject({ timeZone });
      expect(await getFinanceHistory(principal, id, { ...dates, interval: "month" })).toMatchObject(
        { timeZone },
      );
      expect(await searchWorkHistory(principal, id, {})).toMatchObject({ timeZone });
      expect(
        await readHistory(principal, id, { period: "day", groupBy: "agentType" }),
      ).toMatchObject({ timeZone });
    }
  });
});

describe("GET /api/v1/workspaces", () => {
  async function listIds(user: TestUser, query = ""): Promise<string[]> {
    const res = await apiRequest(listWorkspaces, `/workspaces${query}`, { cookie: user.cookie });
    expect(res.status).toBe(200);
    const body = await res.json();
    return (body.data as WorkspaceListItem[]).map((item) => item.id);
  }

  it("returns 401 without a session, before the query is validated", async () => {
    const res = await apiRequest(listWorkspaces, "/workspaces?limit=abc");
    expect(res.status).toBe(401);
    expect((await errorBody(res)).code).toBe("UNAUTHENTICATED");
  });

  it("never returns another user's workspaces", async () => {
    const a = await createSignedInUser(db, "owner@example.com");
    const b = await createSignedInUser(db, "second@example.com");
    const teamA = await createTeamWorkspace(db, a.userId);
    const teamB = await createTeamWorkspace(db, b.userId);
    const personalA = await db.workspace.findFirstOrThrow({
      where: { ownerId: a.userId, type: "PERSONAL" },
    });
    const personalB = await db.workspace.findFirstOrThrow({
      where: { ownerId: b.userId, type: "PERSONAL" },
    });

    const idsA = await listIds(a);
    const idsB = await listIds(b);
    expect(new Set(idsA)).toEqual(new Set([personalA.id, teamA]));
    expect(new Set(idsB)).toEqual(new Set([personalB.id, teamB]));
  });

  it("returns list items with the documented keys and the caller's role", async () => {
    const a = await createSignedInUser(db, "owner@example.com");
    const b = await createSignedInUser(db, "second@example.com");
    await createTeamWorkspace(db, b.userId, [{ userId: a.userId, role: "VIEWER" }]);
    const res = await apiRequest(listWorkspaces, "/workspaces", { cookie: a.cookie });
    const body = await res.json();
    expect(body.pagination).toEqual({ nextCursor: null });
    const items = (body.data as unknown[]).map((item) => WorkspaceListItem.strict().parse(item));
    expect(items.map((item) => [item.type, item.role]).sort()).toEqual([
      ["PERSONAL", "OWNER"],
      ["TEAM", "VIEWER"],
    ]);
  });

  it("pages through 26 workspaces in ascending ID order without overlap", async () => {
    const a = await createSignedInUser(db, "owner@example.com");
    for (let i = 0; i < 25; i++) {
      await createTeamWorkspace(db, a.userId, [], `Team ${i}`);
    }
    const all = (await db.workspaceMember.findMany({ where: { userId: a.userId } }))
      .map((m) => m.workspaceId)
      .sort();
    expect(all).toHaveLength(26);

    const first = await apiRequest(listWorkspaces, "/workspaces", { cookie: a.cookie });
    const firstBody = await first.json();
    expect(firstBody.data).toHaveLength(20);
    expect(firstBody.pagination.nextCursor).toEqual(expect.any(String));

    const second = await apiRequest(
      listWorkspaces,
      `/workspaces?cursor=${firstBody.pagination.nextCursor}`,
      { cookie: a.cookie },
    );
    const secondBody = await second.json();
    expect(secondBody.data).toHaveLength(6);
    expect(secondBody.pagination).toEqual({ nextCursor: null });

    const ids = [...firstBody.data, ...secondBody.data].map((item: WorkspaceListItem) => item.id);
    expect(ids).toEqual(all);
    expect(new Set(ids).size).toBe(26);

    expect(await listIds(a, "?limit=26")).toEqual(all);
    const exact = await apiRequest(listWorkspaces, "/workspaces?limit=26", { cookie: a.cookie });
    expect((await exact.json()).pagination).toEqual({ nextCursor: null });
    const max = await apiRequest(listWorkspaces, "/workspaces?limit=100", { cookie: a.cookie });
    expect(max.status).toBe(200);
  });

  it.each(["limit=101", "limit=0", "limit=abc", "limit=-1", "limit=1e1"])(
    "returns 400 VALIDATION_ERROR for %s",
    async (query) => {
      const a = await createSignedInUser(db, "owner@example.com");
      const res = await apiRequest(listWorkspaces, `/workspaces?${query}`, { cookie: a.cookie });
      expect(res.status).toBe(400);
      expectCommonHeaders(res);
      const error = await errorBody(res);
      expect(error.code).toBe("VALIDATION_ERROR");
      expect(error.details?.[0]?.path).toEqual(["limit"]);
    },
  );

  it.each([
    ["!!!", "not base64url"],
    [Buffer.from("x").toString("base64url"), "not a UUID"],
    [Buffer.from(uuidv7().toUpperCase()).toString("base64url"), "an upper-case UUID"],
  ])("returns 400 VALIDATION_ERROR for a cursor that is %s (%s)", async (cursor) => {
    const a = await createSignedInUser(db, "owner@example.com");
    const res = await apiRequest(
      listWorkspaces,
      `/workspaces?cursor=${encodeURIComponent(cursor)}`,
      {
        cookie: a.cookie,
      },
    );
    expect(res.status).toBe(400);
    const text = await res.clone().text();
    expect(text).not.toContain(cursor);
    const error = await errorBody(res);
    expect(error.code).toBe("VALIDATION_ERROR");
    expect(error.details?.[0]?.path).toEqual(["cursor"]);
  });
});

describe("GET /api/v1/workspaces/[id]", () => {
  it("returns the workspace to a member", async () => {
    const a = await createSignedInUser(db, "owner@example.com");
    const personal = await db.workspace.findFirstOrThrow({ where: { ownerId: a.userId } });
    const res = await apiRequest(getWorkspace, `/workspaces/${personal.id}`, {
      cookie: a.cookie,
      params: { id: personal.id },
    });
    expect(res.status).toBe(200);
    expectCommonHeaders(res);
    const data = WorkspaceDetail.strict().parse((await res.json()).data);
    expect(data).toMatchObject({
      id: personal.id,
      type: "PERSONAL",
      role: "OWNER",
      ownerId: a.userId,
    });
  });

  it("gives the same 404 for another user's workspace and a forged ID", async () => {
    const a = await createSignedInUser(db, "owner@example.com");
    const b = await createSignedInUser(db, "second@example.com");
    const personalA = await db.workspace.findFirstOrThrow({ where: { ownerId: a.userId } });
    const forged = uuidv7();

    const other = await apiRequest(getWorkspace, `/workspaces/${personalA.id}`, {
      cookie: b.cookie,
      params: { id: personalA.id },
    });
    const missing = await apiRequest(getWorkspace, `/workspaces/${forged}`, {
      cookie: b.cookie,
      params: { id: forged },
    });
    expect(other.status).toBe(404);
    expect(missing.status).toBe(404);
    const otherError = await errorBody(other);
    const missingError = await errorBody(missing);
    expect(otherError.code).toBe("WORKSPACE_NOT_FOUND");
    expect({ ...otherError, requestId: "" }).toEqual({ ...missingError, requestId: "" });
    expect(JSON.stringify(otherError)).not.toContain(personalA.id);
  });

  it("returns 400 for an ID that is not a UUID, and 401 first without a session", async () => {
    const a = await createSignedInUser(db, "owner@example.com");
    const invalid = await apiRequest(getWorkspace, "/workspaces/not-a-uuid", {
      cookie: a.cookie,
      params: { id: "not-a-uuid" },
    });
    expect(invalid.status).toBe(400);
    const error = await errorBody(invalid);
    expect(error).toMatchObject({
      code: "VALIDATION_ERROR",
      details: [{ path: ["id"], code: "invalid_format" }],
    });
    expect(JSON.stringify(error)).not.toContain("not-a-uuid");

    const anonymous = await apiRequest(getWorkspace, "/workspaces/not-a-uuid", {
      params: { id: "not-a-uuid" },
    });
    expect(anonymous.status).toBe(401);
  });
});

describe("session refresh", () => {
  function sessionSetCookie(res: Response): string | undefined {
    return res.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE}=`));
  }

  it("forwards the refreshed session cookie after updateAge", async () => {
    const a = await createSignedInUser(db, "owner@example.com");
    const session = await db.session.findFirstOrThrow({
      where: { userId: a.userId },
      orderBy: { createdAt: "desc" },
    });
    await db.session.update({
      where: { id: session.id },
      data: { expiresAt: new Date(Date.now() + 5 * DAY_MS) },
    });

    const res = await apiRequest(getMe, "/me", { cookie: a.cookie });
    expect(res.status).toBe(200);
    const cookie = sessionSetCookie(res);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Max-Age=604800/);
    const refreshed = await db.session.findUniqueOrThrow({ where: { id: session.id } });
    expect(Math.abs(refreshed.expiresAt.getTime() - (Date.now() + 7 * DAY_MS))).toBeLessThan(
      60_000,
    );
  });

  it("sets no cookie for a fresh session", async () => {
    const a = await createSignedInUser(db, "owner@example.com");
    const res = await apiRequest(getMe, "/me", { cookie: a.cookie });
    expect(res.status).toBe(200);
    expect(res.headers.getSetCookie()).toEqual([]);
  });

  it("maps a Better Auth 401 APIError to UNAUTHENTICATED and forwards its cleared cookie", async () => {
    // Better Auth throws APIError UNAUTHORIZED (FAILED_TO_GET_SESSION) and clears the session
    // cookie when the session row is deleted during a refresh. This is the only getSession path
    // that throws a 401 APIError instead of returning null.
    const a = await createSignedInUser(db, "owner@example.com");
    await db.session.updateMany({
      where: { userId: a.userId },
      data: { expiresAt: new Date(Date.now() + 5 * DAY_MS) },
    });
    const context = await getAuth().$context;
    const updateSession = vi
      .spyOn(context.internalAdapter, "updateSession")
      .mockResolvedValue(null);
    try {
      const res = await apiRequest(getMe, "/me", { cookie: a.cookie });
      expect(updateSession).toHaveBeenCalledTimes(1);
      expect(res.status).toBe(401);
      expectCommonHeaders(res);
      expect((await errorBody(res)).code).toBe("UNAUTHENTICATED");
      const cleared = res.headers.getSetCookie().filter((c) => c.startsWith(`${SESSION_COOKIE}=`));
      expect(cleared).toHaveLength(1);
      expect(cleared[0]).toMatch(/Max-Age=0/i);
    } finally {
      updateSession.mockRestore();
    }
  });

  it("forwards the cleared cookie with the 401 for an expired session", async () => {
    const a = await createSignedInUser(db, "owner@example.com");
    await db.session.updateMany({ data: { expiresAt: new Date(Date.now() - 60_000) } });
    const res = await apiRequest(getMe, "/me", { cookie: a.cookie });
    expect(res.status).toBe(401);
    expect(sessionSetCookie(res)).toMatch(/Max-Age=0/i);
  });
});

describe("GET /api/v1/ready", () => {
  it("returns 200 when the test database answers", async () => {
    const res = await apiRequest(getReady, "/ready");
    expect(res.status).toBe(200);
    expectCommonHeaders(res);
    expect(await res.json()).toEqual({ data: { status: "ready" } });
  });
});
