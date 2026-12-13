import { afterAll, beforeEach, describe, expect, it } from "vitest";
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
      SELECT date_trunc('milliseconds', clock_timestamp()) AS now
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
