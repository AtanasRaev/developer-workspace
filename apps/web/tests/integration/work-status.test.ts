import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { DELETE as leaveTeam } from "@/app/api/v1/workspaces/[id]/members/self/route";
import {
  GET as getSharing,
  PATCH as setSharing,
} from "@/app/api/v1/workspaces/[id]/work-status/route";
import { getDb } from "@/lib/db";
import { apiRequest } from "../setup/api-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = getDb();
beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

const jsonHeaders = {
  origin: "http://localhost:3000",
  "content-type": "application/json",
};

function patchSharing(id: string, cookie: string | undefined, body: object) {
  return apiRequest(setSharing, `/workspaces/${id}/work-status`, {
    method: "PATCH",
    params: { id },
    cookie,
    headers: jsonHeaders,
    body: JSON.stringify({ membershipVersion: null, ...body }),
  });
}

function readSharing(id: string, cookie: string | undefined) {
  return apiRequest(getSharing, `/workspaces/${id}/work-status`, { params: { id }, cookie });
}

async function expectSharing(
  id: string,
  cookie: string,
  shareWorkStatus: boolean,
  shareWorkProject = false,
) {
  const response = await readSharing(id, cookie);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const json = await response.json();
  expect(json).toEqual({
    data: { shareWorkStatus, shareWorkProject, membershipVersion: expect.any(String) },
  });
  return json.data.membershipVersion as string;
}

function getMembership(workspaceId: string, userId: string) {
  return db.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: {
      shareWorkStatus: true,
      shareWorkProject: true,
      membershipVersion: true,
      updatedAt: true,
    },
  });
}

async function fixture() {
  const owner = await createSignedInUser(db, "owner@example.com", "Team owner");
  const member = await createSignedInUser(db, "member@example.com", "Team member");
  const team = await createTeamWorkspace(db, owner.userId, [
    { userId: member.userId, role: "MEMBER" },
  ]);
  return { owner, member, team };
}

describe("Team work status sharing", () => {
  it("starts off and lets each member opt in or out for each Team", async () => {
    const { owner, member, team } = await fixture();
    const secondTeam = await createTeamWorkspace(db, member.userId);

    const membershipVersion = await expectSharing(team, member.cookie, false);
    const optedIn = await patchSharing(team, member.cookie, {
      shareWorkStatus: true,
      membershipVersion,
    });
    expect(optedIn.status).toBe(200);
    expect(optedIn.headers.get("cache-control")).toBe("no-store");
    expect(await optedIn.json()).toEqual({ data: { shareWorkStatus: true } });
    await expectSharing(team, member.cookie, true);
    await expectSharing(team, owner.cookie, false);
    await expectSharing(secondTeam, member.cookie, false);

    const optedOut = await patchSharing(team, member.cookie, {
      shareWorkStatus: false,
      membershipVersion,
    });
    expect(optedOut.status).toBe(200);
    expect(await optedOut.json()).toEqual({ data: { shareWorkStatus: false } });
    await expectSharing(team, member.cookie, false);
  });

  it("keeps project consent on an old status-on request and clears it on status-off", async () => {
    const { member, team } = await fixture();
    const { cookie } = member;
    const membershipVersion = await expectSharing(team, cookie, false);
    const statusOnly = { shareWorkStatus: true, membershipVersion };
    const both = { ...statusOnly, shareWorkProject: true };
    expect((await patchSharing(team, cookie, both)).status).toBe(200);
    await expectSharing(team, cookie, true, true);
    expect(await (await patchSharing(team, cookie, statusOnly)).json()).toEqual({
      data: { shareWorkStatus: true },
    });
    await expectSharing(team, cookie, true, true);
    expect(
      (await patchSharing(team, cookie, { ...statusOnly, shareWorkProject: false })).status,
    ).toBe(200);
    await expectSharing(team, cookie, true);

    expect((await patchSharing(team, cookie, both)).status).toBe(200);
    expect(
      (await patchSharing(team, cookie, { shareWorkStatus: false, membershipVersion })).status,
    ).toBe(200);
    await expectSharing(team, cookie, false);
    expect((await patchSharing(team, cookie, statusOnly)).status).toBe(200);
    await expectSharing(team, cookie, true);
  });

  it("clears project sharing when the previous app turns off status sharing", async () => {
    const { member, team } = await fixture();
    const membershipVersion = await expectSharing(team, member.cookie, false);
    const both = { shareWorkStatus: true, shareWorkProject: true, membershipVersion };
    expect((await patchSharing(team, member.cookie, both)).status).toBe(200);
    await expectSharing(team, member.cookie, true, true);

    const where = {
      workspaceId: team,
      userId: member.userId,
      membershipVersion,
      workspace: { type: "TEAM" as const },
    };
    const presence = await db.workspaceMember.updateMany({
      where,
      data: { shareOnlinePresence: true },
    });
    expect(presence.count).toBe(1);
    expect(await getMembership(team, member.userId)).toMatchObject(both);

    // The previous app writes only the status preference.
    const result = await db.workspaceMember.updateMany({ where, data: { shareWorkStatus: false } });
    expect(result.count).toBe(1);
    await expectSharing(team, member.cookie, false, false);

    await db.workspaceMember.updateMany({ where, data: { shareWorkStatus: true } });
    await expectSharing(team, member.cookie, true, false);
  });

  it("rejects project sharing without status sharing before the write", async () => {
    const { member, team } = await fixture();
    const membershipVersion = await expectSharing(team, member.cookie, false);
    const both = { shareWorkStatus: true, shareWorkProject: true, membershipVersion };
    expect((await patchSharing(team, member.cookie, both)).status).toBe(200);
    const before = await getMembership(team, member.userId);
    expect(before).toMatchObject({ ...both, updatedAt: expect.any(Date) });

    const response = await patchSharing(team, member.cookie, {
      shareWorkStatus: false,
      shareWorkProject: true,
      membershipVersion,
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
    expect(await getMembership(team, member.userId)).toEqual(before);
  });

  it("never restores project consent when status-only requests race to toggle sharing", async () => {
    const { member, team } = await fixture();
    const { cookie } = member;
    const membershipVersion = await expectSharing(team, cookie, false);
    const on = { shareWorkStatus: true, membershipVersion };
    expect((await patchSharing(team, cookie, { ...on, shareWorkProject: true })).status).toBe(200);
    const results = await Promise.all([
      patchSharing(team, cookie, { shareWorkStatus: false, membershipVersion }),
      patchSharing(team, cookie, on),
    ]);
    expect(results.map(({ status }) => status)).toEqual([200, 200]);
    expect(await getMembership(team, member.userId)).toMatchObject({ shareWorkProject: false });
    expect((await patchSharing(team, cookie, on)).status).toBe(200);
    await expectSharing(team, cookie, true);
  });

  it("checks current Team membership and rejects another target even for the Owner", async () => {
    const { owner, member, team } = await fixture();
    const outsider = await createSignedInUser(db, "outsider@example.com");
    const personal = await db.workspace.findFirstOrThrow({
      where: { ownerId: owner.userId, type: "PERSONAL" },
      select: { id: true },
    });

    expect((await readSharing(team, undefined)).status).toBe(401);
    expect((await readSharing(team, outsider.cookie)).status).toBe(404);
    expect((await readSharing(personal.id, owner.cookie)).status).toBe(404);
    expect((await patchSharing(team, undefined, { shareWorkStatus: true })).status).toBe(401);
    expect((await patchSharing(team, outsider.cookie, { shareWorkStatus: true })).status).toBe(404);
    expect((await patchSharing(personal.id, owner.cookie, { shareWorkStatus: true })).status).toBe(
      404,
    );
    const membershipVersion = await expectSharing(team, owner.cookie, false);
    const memberVersion = await expectSharing(team, member.cookie, false);
    expect(
      (
        await patchSharing(team, owner.cookie, {
          userId: member.userId,
          shareWorkStatus: true,
          membershipVersion: memberVersion,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await patchSharing(team, owner.cookie, {
          shareWorkStatus: true,
          membershipVersion: memberVersion,
        })
      ).status,
    ).toBe(409);
    expect(
      (await patchSharing(team, owner.cookie, { shareWorkStatus: true, membershipVersion })).status,
    ).toBe(200);
    expect(await getMembership(team, owner.userId)).toMatchObject({ shareWorkStatus: true });
    expect(await getMembership(team, member.userId)).toMatchObject({ shareWorkStatus: false });
  });

  it("deletes the preference when a Member leaves and starts off when they rejoin", async () => {
    const { member, team } = await fixture();
    const membershipVersion = await expectSharing(team, member.cookie, false);
    const optIn = { shareWorkStatus: true, shareWorkProject: true, membershipVersion };
    expect((await patchSharing(team, member.cookie, optIn)).status).toBe(200);
    await expectSharing(team, member.cookie, true, true);
    const left = await apiRequest(leaveTeam, `/workspaces/${team}/members/self`, {
      method: "DELETE",
      params: { id: team },
      cookie: member.cookie,
      headers: jsonHeaders,
      body: JSON.stringify({ membershipVersion }),
    });
    expect(left.status).toBe(200);
    expect(await getMembership(team, member.userId)).toBeNull();
    expect((await readSharing(team, member.cookie)).status).toBe(404);
    expect((await patchSharing(team, member.cookie, optIn)).status).toBe(404);

    await db.workspaceMember.create({
      data: { workspaceId: team, userId: member.userId, role: "MEMBER" },
    });
    expect((await patchSharing(team, member.cookie, optIn)).status).toBe(409);
    await expectSharing(team, member.cookie, false);
  });
});
