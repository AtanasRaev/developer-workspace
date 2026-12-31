import { currentTeamReceipts } from "@/modules/workspaces/invitations";
import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as verifyEmail } from "@/app/api/v1/account/email-verification/route";
import { GET as inbox, POST as accept } from "@/app/api/v1/team-invitations/route";
import {
  DELETE as revoke,
  GET as outgoing,
  POST as issue,
} from "@/app/api/v1/workspaces/[id]/invitations/route";
import { GET as projects } from "@/app/api/v1/workspaces/[id]/projects/route";
import { GET as workspace } from "@/app/api/v1/workspaces/[id]/route";
import { GET as timeSummary } from "@/app/api/v1/workspaces/[id]/time-summary/route";
import { getDb } from "@/lib/db";
import * as verificationMail from "@/modules/identity/verification-mail";
import { apiRequest } from "../setup/api-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

const mail = { send: vi.fn<(message: { to: string; code: string }) => Promise<void>>() };

function emailRequest(body: object, cookie?: string, headers: Record<string, string> = {}) {
  return apiRequest(verifyEmail, "/account/email-verification", {
    method: "POST",
    cookie,
    headers: { origin: "http://localhost:3000", "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

async function requestCode(cookie: string, address: string) {
  const request = await emailRequest({ action: "request" }, cookie);
  expect(request.status).toBe(200);
  expect(request.headers.get("cache-control")).toBe("no-store");
  expect(await request.json()).toEqual({ data: { status: "sent" } });
  const [delivery] = mail.send.mock.lastCall!;
  expect(delivery.to).toBe(address);
  return delivery.code;
}

function confirmCode(cookie: string, code: string) {
  return emailRequest({ action: "confirm", code }, cookie);
}

const db = getDb();

beforeEach(async () => {
  await resetTestDatabase(db);
  mail.send.mockReset().mockResolvedValue(undefined);
  vi.spyOn(verificationMail, "getVerificationMailer").mockReturnValue(mail.send);
});
afterEach(() => vi.restoreAllMocks());
afterAll(() => db.$disconnect());

function teamRequest(
  handler: typeof issue,
  method: string,
  id: string,
  cookie?: string,
  body?: object,
  headers: Record<string, string> = {},
) {
  return apiRequest(handler, `/workspaces/${id}/invitations`, {
    method,
    params: { id },
    cookie,
    headers: { origin: "http://localhost:3000", "content-type": "application/json", ...headers },
    body: body && JSON.stringify(body),
  });
}

function acceptRequest(
  invitationId: string,
  cookie?: string,
  headers: Record<string, string> = {},
) {
  return apiRequest(accept, "/team-invitations", {
    method: "POST",
    cookie,
    headers: { origin: "http://localhost:3000", "content-type": "application/json", ...headers },
    body: JSON.stringify({ invitationId }),
  });
}

function readInbox(cookie: string) {
  return apiRequest(inbox, "/team-invitations", { cookie });
}

async function setup() {
  const owner = await createSignedInUser(db, "owner@example.com");
  const guest = await createSignedInUser(db, "team_guest@example.com");
  const other = await createSignedInUser(db, "teamxguest@example.com");
  const team = await createTeamWorkspace(db, owner.userId, undefined, "Test Team");
  const personal = await db.workspace.findFirstOrThrow({
    where: { ownerId: owner.userId, type: "PERSONAL" },
  });
  async function verify({ cookie, email } = guest) {
    const code = await requestCode(cookie, email);
    expect((await confirmCode(cookie, code)).status).toBe(200);
  }
  const send = (email = guest.email) => teamRequest(issue, "POST", team, owner.cookie, { email });
  async function issueOne() {
    const res = await send();
    expect(res.status).toBe(201);
    expect(res.headers.get("cache-control")).toBe("no-store");
    return (await res.json()).data.id as string;
  }
  return { owner, guest, other, team, personal, verify, send, issueOne };
}

describe("Team invitations", () => {
  it("limits management to the actual Team Owner and mutations to same-origin sessions", async () => {
    const { owner, guest, other, team, personal, issueOne, verify } = await setup();
    await verify();
    const invitationId = await issueOne();
    const adminTeam = await createTeamWorkspace(db, owner.userId, [
      { userId: guest.userId, role: "ADMIN" },
    ]);
    expect((await teamRequest(issue, "POST", team, undefined, { email: guest.email })).status).toBe(
      401,
    );
    expect(
      (
        await teamRequest(
          issue,
          "POST",
          team,
          owner.cookie,
          { email: guest.email },
          { origin: "https://other.example" },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await teamRequest(
          issue,
          "POST",
          team,
          undefined,
          { email: guest.email },
          { authorization: "Bearer example" },
        )
      ).status,
    ).toBe(401);
    expect(
      (await teamRequest(issue, "POST", personal.id, owner.cookie, { email: guest.email })).status,
    ).toBe(404);
    expect(
      (await teamRequest(issue, "POST", adminTeam, guest.cookie, { email: other.email })).status,
    ).toBe(403);
    expect((await teamRequest(outgoing, "GET", team, guest.cookie)).status).toBe(404);
    expect((await teamRequest(revoke, "DELETE", team, guest.cookie, { invitationId })).status).toBe(
      404,
    );
    expect(
      (await teamRequest(revoke, "DELETE", adminTeam, owner.cookie, { invitationId })).status,
    ).toBe(404);
    expect((await acceptRequest(invitationId, undefined)).status).toBe(401);
    expect(
      (await acceptRequest(invitationId, guest.cookie, { authorization: "Bearer example" })).status,
    ).toBe(400);
    expect(
      (await acceptRequest(invitationId, guest.cookie, { origin: "https://other.example" })).status,
    ).toBe(403);

    await db.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: adminTeam, userId: guest.userId } },
      data: { role: "OWNER" },
    });
    expect(
      (await teamRequest(issue, "POST", adminTeam, guest.cookie, { email: other.email })).status,
    ).toBe(404);
    const sent = await teamRequest(outgoing, "GET", team, owner.cookie);
    expect((await sent.json()).data).toEqual([
      { id: invitationId, email: guest.email, expiresAt: expect.any(String) },
    ]);
  });

  it("matches the existing verified account exactly, ignoring case but not wildcard characters", async () => {
    const { guest, other, send, verify } = await setup();
    await verify(other);
    expect((await send()).status).toBe(409);
    expect((await send("absent@example.com")).status).toBe(409);
    await verify();
    const results = await Promise.all([send(guest.email.toUpperCase()), send(guest.email)]);
    expect(results.map(({ status }) => status).sort()).toEqual([201, 409]);
    const [invitation] = await db.teamInvitation.findMany();
    expect(invitation).toMatchObject({ inviteeId: guest.userId, email: guest.email });
    expect(invitation!.expiresAt.getTime() - invitation!.createdAt.getTime()).toBe(604800000);
    const view = await readInbox(guest.cookie);
    expect((await view.json()).data).toEqual([
      { id: invitation!.id, workspaceName: "Test Team", expiresAt: expect.any(String) },
    ]);
    expect((await (await readInbox(other.cookie)).json()).data).toEqual([]);
    expect((await acceptRequest(invitation!.id, other.cookie)).status).toBe(404);

    await db.user.update({ where: { id: guest.userId }, data: { email: "changed@example.com" } });
    expect((await readInbox(guest.cookie)).status).toBe(401);
    expect((await acceptRequest(invitation!.id, guest.cookie)).status).toBe(401);
    await db.user.update({
      where: { id: guest.userId },
      data: { email: guest.email, emailVerified: false },
    });
    expect((await acceptRequest(invitation!.id, guest.cookie)).status).toBe(401);
  });

  it("consumes once, creates only a Member, and exposes neither Personal nor financial data", async () => {
    const { guest, team, personal, issueOne, send, verify } = await setup();
    await verify();
    const invitationId = await issueOne();
    const results = await Promise.all([
      acceptRequest(invitationId, guest.cookie),
      acceptRequest(invitationId, guest.cookie),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 404]);
    expect(
      await db.workspaceMember.findMany({ where: { workspaceId: team, userId: guest.userId } }),
    ).toEqual([
      expect.objectContaining({
        workspaceId: team,
        userId: guest.userId,
        role: "MEMBER",
        shareWorkStatus: false,
        shareWorkProject: false,
        shareLastActive: false,
        lastActiveHour: null,
      }),
    ]);
    expect(await db.teamInvitation.findUnique({ where: { id: invitationId } })).toMatchObject({
      acceptedAt: expect.any(Date),
      revokedAt: null,
    });
    expect((await send()).status).toBe(409);
    expect((await (await readInbox(guest.cookie)).json()).data).toEqual([]);
    const teamRead = await apiRequest(workspace, `/workspaces/${team}`, {
      params: { id: team },
      cookie: guest.cookie,
    });
    expect((await teamRead.json()).data).toMatchObject({ role: "MEMBER", type: "TEAM" });
    const teamProjects = await apiRequest(projects, `/workspaces/${team}/projects`, {
      params: { id: team },
      cookie: guest.cookie,
    });
    expect(teamProjects.status).toBe(200);
    expect((await teamProjects.json()).data).toEqual([]);
    const personalProjects = await apiRequest(projects, `/workspaces/${personal.id}/projects`, {
      params: { id: personal.id },
      cookie: guest.cookie,
    });
    expect(personalProjects.status).toBe(404);
    for (const id of [team, personal.id]) {
      const summary = await apiRequest(
        timeSummary,
        `/workspaces/${id}/time-summary?date=2026-12-01`,
        {
          params: { id },
          cookie: guest.cookie,
        },
      );
      expect([403, 404]).toContain(summary.status);
    }
    await db.workspaceMember.delete({
      where: { workspaceId_userId: { workspaceId: team, userId: guest.userId } },
    });
    expect((await acceptRequest(invitationId, guest.cookie)).status).toBe(404);
    expect(
      await db.workspaceMember.count({ where: { workspaceId: team, userId: guest.userId } }),
    ).toBe(0);
  });

  it("keeps revoked and expired invitations spent and serializes revoke against accept", async () => {
    const { owner, guest, team, issueOne, verify } = await setup();
    await verify();
    const revokedId = await issueOne();
    expect(
      (await teamRequest(revoke, "DELETE", team, owner.cookie, { invitationId: revokedId })).status,
    ).toBe(200);
    expect((await acceptRequest(revokedId, guest.cookie)).status).toBe(404);

    const expiredId = await issueOne();
    await db.teamInvitation.update({
      where: { id: expiredId },
      data: {
        createdAt: new Date("2020-01-01T00:00:00Z"),
        expiresAt: new Date("2020-01-08T00:00:00Z"),
      },
    });
    expect((await (await readInbox(guest.cookie)).json()).data).toEqual([]);
    expect((await acceptRequest(expiredId, guest.cookie)).status).toBe(404);
    expect((await acceptRequest(randomUUID(), guest.cookie)).status).toBe(404);
    expect(
      (await teamRequest(revoke, "DELETE", team, owner.cookie, { invitationId: expiredId })).status,
    ).toBe(404);

    const invitationId = await issueOne();
    const [accepted, revoked] = await Promise.all([
      acceptRequest(invitationId, guest.cookie),
      teamRequest(revoke, "DELETE", team, owner.cookie, { invitationId }),
    ]);
    expect([accepted.status, revoked.status].sort()).toEqual([200, 404]);
    const stored = await db.teamInvitation.findUniqueOrThrow({ where: { id: invitationId } });
    expect(stored.acceptedAt !== null).toBe(accepted.ok);
    expect(stored.revokedAt !== null).toBe(revoked.ok);
    expect(
      await db.workspaceMember.count({ where: { workspaceId: team, userId: guest.userId } }),
    ).toBe(Number(accepted.ok));
  });
});

describe("Account email verification", () => {
  it("uses only the current address, requires an origin-bound session and accepts repeats of a verified code", async () => {
    const { guest, other, send } = await setup();
    expect((await emailRequest({ action: "request" })).status).toBe(401);
    expect(
      (await emailRequest({ action: "request" }, guest.cookie, { origin: "https://other.example" }))
        .status,
    ).toBe(403);
    expect(
      (await emailRequest({ action: "request", email: other.email }, guest.cookie)).status,
    ).toBe(400);
    expect(mail.send).not.toHaveBeenCalled();

    // A legacy or manually set flag is insufficient without successful verification.
    await db.user.update({ where: { id: guest.userId }, data: { emailVerified: true } });
    expect((await send()).status).toBe(409);
    await db.user.update({ where: { id: guest.userId }, data: { emailVerified: false } });

    expect((await emailRequest({ action: "request" }, guest.cookie)).status).toBe(401);
    expect(mail.send).not.toHaveBeenCalled();
    await db.user.update({ where: { id: guest.userId }, data: { emailVerified: true } });

    const requests = await Promise.all([
      emailRequest({ action: "request" }, guest.cookie),
      emailRequest({ action: "request" }, guest.cookie),
    ]);
    expect(requests.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(mail.send).toHaveBeenCalledTimes(1);
    const [{ code, to }] = mail.send.mock.lastCall!;
    expect(to).toBe(guest.email);
    const stored = await db.accountEmailVerification.findUniqueOrThrow({
      where: { userId: guest.userId },
    });
    expect(stored.digest).toBe(createHash("sha256").update(code).digest("hex"));
    expect(stored.expiresAt.getTime() - stored.issuedAt.getTime()).toBe(15 * 60_000);

    expect((await confirmCode(other.cookie, code)).status).toBe(409);
    const confirmations = await Promise.all([
      confirmCode(guest.cookie, code),
      confirmCode(guest.cookie, code),
    ]);
    for (const response of [...confirmations, await confirmCode(guest.cookie, code)]) {
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ data: { status: "verified" } });
    }
    const wrong = (code[0] === "0" ? "1" : "0") + code.slice(1);
    expect((await confirmCode(guest.cookie, wrong)).status).toBe(409);
    await db.$executeRaw`
      UPDATE "AccountEmailVerification" SET "issuedAt" = "issuedAt" - interval '16 minutes',
        "expiresAt" = "expiresAt" - interval '16 minutes',
        "verifiedAt" = "verifiedAt" - interval '16 minutes' WHERE "userId" = ${guest.userId}::uuid
    `;
    const where = { userId: guest.userId };
    const proof = await db.accountEmailVerification.findUniqueOrThrow({ where });
    expect(proof.verifiedAt).not.toBeNull();
    const repeat = await confirmCode(guest.cookie, code);
    expect(repeat.status).toBe(200);
    expect(await repeat.json()).toEqual({ data: { status: "verified" } });
    expect(await db.accountEmailVerification.findUniqueOrThrow({ where })).toEqual(proof);
    expect((await send()).status).toBe(201);
  });

  it("rejects expired, replaced and wrong-address codes, including after a change back", async () => {
    const { guest, send } = await setup();
    const expiredCode = await requestCode(guest.cookie, guest.email);
    await db.$executeRaw`
      UPDATE "AccountEmailVerification" SET "issuedAt" = "issuedAt" - interval '16 minutes',
        "expiresAt" = "expiresAt" - interval '16 minutes' WHERE "userId" = ${guest.userId}::uuid
    `;
    expect((await confirmCode(guest.cookie, expiredCode)).status).toBe(409);
    const staleCode = await requestCode(guest.cookie, guest.email);
    await db.$executeRaw`
      UPDATE "AccountEmailVerification" SET "issuedAt" = "issuedAt" - interval '2 minutes',
        "expiresAt" = "expiresAt" - interval '2 minutes' WHERE "userId" = ${guest.userId}::uuid
    `;
    const currentCode = await requestCode(guest.cookie, guest.email);
    expect((await confirmCode(guest.cookie, staleCode)).status).toBe(409);
    const changed = "changed@example.com";
    await db.user.update({ where: { id: guest.userId }, data: { email: changed } });
    expect((await confirmCode(guest.cookie, currentCode)).status).toBe(401);
    const changedUser = await createSignedInUser(db, changed);
    const changedCode = await requestCode(changedUser.cookie, changed);
    expect((await confirmCode(changedUser.cookie, changedCode)).status).toBe(200);

    await db.user.update({
      where: { id: guest.userId },
      data: { email: guest.email, emailVerified: true },
    });
    expect((await db.user.findUniqueOrThrow({ where: { id: guest.userId } })).emailVerified).toBe(
      false,
    );
    expect((await confirmCode(changedUser.cookie, currentCode)).status).toBe(401);
    const restoredUser = await createSignedInUser(db, guest.email);
    expect(restoredUser.userId).toBe(guest.userId);
    expect((await confirmCode(restoredUser.cookie, changedCode)).status).toBe(409);
    expect((await confirmCode(restoredUser.cookie, currentCode)).status).toBe(409);
    expect((await send()).status).toBe(409);
  });
});

it("resolves only the current account’s accepted invitation while membership lasts", async () => {
  const { guest, team, other, issueOne, verify } = await setup();
  await verify();
  const id = await issueOne();
  const receipts = (userId: string) =>
    currentTeamReceipts({ userId, authMethod: "session", sessionId: randomUUID() });
  expect(await receipts(guest.userId)).toEqual([]);
  expect((await acceptRequest(id, guest.cookie)).ok).toBe(true);
  expect(await receipts(guest.userId)).toEqual([{ id, workspaceId: team }]);
  expect(await receipts(other.userId)).toEqual([]);
  await db.workspaceMember.deleteMany({ where: { userId: guest.userId, workspaceId: team } });
  expect(await receipts(guest.userId)).toEqual([]);
});
