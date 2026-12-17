import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import { POST as intake } from "@/app/api/v1/herdr/intake/route";
import { GET as me } from "@/app/api/v1/me/route";
import { GET as tasks } from "@/app/api/v1/workspaces/[id]/projects/[projectId]/tasks/route";
import { PATCH as timer } from "@/app/api/v1/workspaces/[id]/timer/route";
import type { Prisma } from "@/generated/prisma/client";
import { createAuth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getAuthEnv } from "@/lib/env/server";
import { readPageSession } from "@/lib/page-session";
import * as verificationMail from "@/modules/identity/verification-mail";
import { ensurePersonalWorkspace } from "@/modules/identity/bootstrap";
import { enrollHerdrDevice } from "@/modules/herdr/devices";
import { issueProjectTerminalToken } from "@/modules/terminal-tokens";
import { requireAuth } from "@/modules/workspaces/authorization";
import { apiRequest } from "../setup/api-request";
import {
  authRequest,
  BASE_URL,
  deleteCapturedMail,
  readCapturedMail,
  sessionCookie,
  verifyCapturedEmail,
} from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { cookieHeaders, createSignedInUser, PASSWORD, type TestUser } from "../setup/users";

const db = getDb();
const email = "owner@example.com";
const newPassword = `${PASSWORD}-replacement`;
const conflictingHosts = {
  host: "wrong.example.invalid",
  "x-forwarded-host": "forwarded.example.invalid",
};

beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

function signUp(password = PASSWORD, name = "Owner") {
  return authRequest("/sign-up/email", { body: { email, password, name } });
}

function signIn(password = PASSWORD) {
  return authRequest("/sign-in/email", { body: { email, password } });
}

function verify(token: string, password = PASSWORD) {
  return authRequest("/verify-email", {
    origin: BASE_URL,
    body: { token, newPassword: password, name: "Owner" },
  });
}

function resend() {
  return authRequest("/send-verification-email", {
    headers: conflictingHosts,
    requestOrigin: "https://request.example.invalid",
    body: { email },
  });
}

function requestReset() {
  return authRequest("/request-password-reset", {
    headers: conflictingHosts,
    requestOrigin: "https://request.example.invalid",
    body: { email },
  });
}

function reset(token: string) {
  return authRequest("/reset-password", { body: { token, newPassword } });
}

async function tokenFor(kind: "verify" | "reset") {
  const link = await readCapturedMail(kind, email);
  expect(link.origin).toBe(getAuthEnv().BETTER_AUTH_URL);
  expect(link.search).toBe("");
  return new URLSearchParams(link.hash.slice(1)).get("token")!;
}

async function issueCredentials(user: TestUser) {
  const principal = await requireAuth(cookieHeaders(user.cookie));
  const { id } = await db.workspace.findFirstOrThrow({ where: { ownerId: user.userId } });
  const { id: projectId } = await db.project.create({
    data: { workspaceId: id, name: "Fixture", creationKey: randomUUID() },
  });
  const read = await issueProjectTerminalToken(principal, id, projectId, {
    purpose: "TASK_READ",
    control: false,
  });
  const control = await issueProjectTerminalToken(principal, id, projectId, {
    purpose: "TIMER",
    control: true,
  });
  const device = await enrollHerdrDevice(principal, id);
  return {
    tasks: () =>
      apiRequest(tasks, `/workspaces/${id}/projects/${projectId}/tasks`, {
        params: { id, projectId },
        headers: { authorization: `Bearer ${read.token}` },
      }),
    timer: () =>
      apiRequest(timer, `/workspaces/${id}/timer`, {
        method: "PATCH",
        params: { id },
        headers: { authorization: `Bearer ${control.token}`, "content-type": "application/json" },
        body: JSON.stringify({
          action: "start",
          projectId,
          revision: 0,
          requestKey: randomUUID(),
          gitContext: { state: "detached" },
        }),
      }),
    device: () =>
      apiRequest(intake, "/herdr/intake", {
        method: "POST",
        headers: {
          authorization: `Bearer ${device.credential}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          version: 1,
          submissionId: randomUUID(),
          streamId: randomUUID(),
          sequence: 0,
          sentAt: new Date().toISOString(),
          kind: "baseline",
          gapBeforeBaseline: false,
          observations: [],
        }),
      }),
  };
}

it("replaces a registration link and saves only the password and name from activation", async () => {
  const signup = await signUp(`${PASSWORD}-initial`, "First registration");
  expect(signup.status).toBe(200);
  expect(sessionCookie(signup)).toBeUndefined();
  expect(await db.account.count()).toBe(0);
  expect((await db.user.findUniqueOrThrow({ where: { email } })).name).toBe("");
  expect((await signIn(`${PASSWORD}-initial`)).status).toBe(401);
  expect(await db.workspace.count()).toBe(0);

  const first = await tokenFor("verify");
  await deleteCapturedMail("verify", email);
  expect((await signUp(`${PASSWORD}-second`, "Second registration")).status).toBe(200);
  const second = await tokenFor("verify");
  expect(second).not.toBe(first);
  await deleteCapturedMail("verify", email);
  expect((await resend()).status).toBe(200);
  const token = await tokenFor("verify");
  expect(token).not.toBe(second);
  expect((await verify(first)).status).toBe(400);
  expect((await verify(second)).status).toBe(400);

  const { id, addressVersion } = await db.user.findUniqueOrThrow({ where: { email } });
  const stored = await db.authEmailToken.findFirstOrThrow();
  expect(stored).toMatchObject({
    userId: id,
    addressVersion,
    digest: createHash("sha256").update(token).digest("hex"),
  });
  const attempts = await Promise.all([verify(token), verify(token)]);
  expect(attempts.map(({ status }) => status).sort()).toEqual([200, 400]);
  expect(await db.authEmailToken.count()).toBe(0);
  expect(await db.session.count()).toBe(0);
  expect((await signIn(`${PASSWORD}-initial`)).status).toBe(401);
  expect((await signIn(`${PASSWORD}-second`)).status).toBe(401);
  expect(sessionCookie(await signIn())).toBeDefined();
  expect((await db.user.findUniqueOrThrow({ where: { email } })).name).toBe("Owner");
  expect(await db.workspace.count()).toBe(1);
});

it("rejects expired activation links and used and unused links after address changes", async () => {
  await signUp();
  const expired = await tokenFor("verify");
  await db.authEmailToken.updateMany({ data: { expiresAt: new Date(0) } });
  expect((await verify(expired)).status).toBe(400);
  await resend();
  const used = await tokenFor("verify");
  expect((await verify(used)).status).toBe(200);
  const account = await db.user.findUniqueOrThrow({ where: { email } });
  const change = (next: string) =>
    db.user.update({ where: { id: account.id }, data: { email: next } });
  await change("changed@example.com");
  await change(email);
  expect((await verify(used)).status).toBe(400);
  expect((await resend()).status).toBe(200);
  const unused = await tokenFor("verify");
  const stale = await db.authEmailToken.findFirstOrThrow();
  await change("changed@example.com");
  await change(email);
  expect(await db.authEmailToken.count()).toBe(0);
  expect((await verify(unused)).status).toBe(400);
  await db.authEmailToken.create({ data: stale });
  expect((await verify(unused)).status).toBe(400);
  expect(await db.user.findUniqueOrThrow({ where: { email } })).toMatchObject({
    addressVersion: account.addressVersion + 4,
    emailVerified: false,
  });
});

it("reactivates a mixed-case stored address and keeps that exact mailbox for recovery", async () => {
  const user = await createSignedInUser(db, email);
  const updatedEmail = email.toUpperCase();
  await db.user.update({ where: { id: user.userId }, data: { email: updatedEmail } });
  await deleteCapturedMail("verify", email);
  const delivery = vi.spyOn(verificationMail, "sendAuthLink");
  try {
    expect((await signUp()).status).toBe(200);
    expect(delivery).toHaveBeenLastCalledWith(updatedEmail, "verify", expect.any(String));
    const token = await tokenFor("verify");
    expect((await verify(token, newPassword)).status).toBe(200);
    expect((await db.user.findUniqueOrThrow({ where: { email: updatedEmail } })).id).toBe(
      user.userId,
    );
    expect(await db.user.count()).toBe(1);
    expect(sessionCookie(await signIn(newPassword))).toBeDefined();
    expect((await requestReset()).status).toBe(200);
    expect(delivery).toHaveBeenLastCalledWith(updatedEmail, "reset", expect.any(String));
  } finally {
    delivery.mockRestore();
  }
});

it.each(["/send-verification-email", "/request-password-reset"])(
  "%s uses the same response and rate limits for known and unknown addresses",
  async (path) => {
    await signUp();
    const request = (address: string, lastOctet: number) =>
      authRequest(path, {
        body: { email: address },
        origin: BASE_URL,
        ip: `192.0.2.${lastOctet}`,
      });
    const start = Date.now();
    const known = await request(email, 1);
    expect(Date.now() - start).toBeGreaterThanOrEqual(490);
    expect(known.status).toBe(200);
    const body = await known.json();
    const unknown = await request("unknown@example.invalid", 2);
    expect(unknown.status).toBe(200);
    expect(await unknown.json()).toEqual(body);
    await verifyCapturedEmail(email);
    const cookie = sessionCookie(await signIn());
    expect(cookie).toBeDefined();
    const signedIn = await authRequest(path, {
      cookie,
      origin: BASE_URL,
      ip: "192.0.2.3",
      body: { email },
    });
    expect(await signedIn.json()).toEqual(body);
    expect((await request(email.toUpperCase(), 4)).status).toBe(200);
    expect((await request(email, 5)).status).toBe(429);
    for (const ip of [6, 7])
      expect((await request("unknown@example.invalid", ip)).status).toBe(200);
    expect((await request("unknown@example.invalid", 8)).status).toBe(429);
  },
);

it("blocks unverified sessions before renewal or workspace repair and blocks token and device access", async () => {
  const user = await createSignedInUser(db, email);
  const credentials = await issueCredentials(user);
  const updatedAt = new Date(Date.now() - 2 * 24 * 60 * 60_000);
  await db.session.updateMany({
    where: { userId: user.userId },
    data: { updatedAt, expiresAt: new Date(Date.now() + 60_000) },
  });
  await db.userPreferences.delete({ where: { userId: user.userId } });
  await db.user.update({ where: { id: user.userId }, data: { emailVerified: false } });

  expect(await readPageSession(cookieHeaders(user.cookie))).toBeNull();
  expect((await apiRequest(me, "/me", { cookie: user.cookie })).status).toBe(401);
  expect(
    await (await authRequest("/get-session", { method: "GET", cookie: user.cookie })).json(),
  ).toBeNull();
  expect(await db.session.findFirstOrThrow({ where: { userId: user.userId } })).toMatchObject({
    updatedAt,
  });
  await expect(ensurePersonalWorkspace(user.userId, db)).rejects.toMatchObject({
    code: "UNAUTHENTICATED",
  });
  expect(await db.userPreferences.count()).toBe(0);
  for (const call of Object.values(credentials)) expect((await call()).status).toBe(401);
});

it("revokes credentials at an email change and rejects a reset sent to the old address", async () => {
  const user = await createSignedInUser(db, email);
  const credentials = await issueCredentials(user);
  expect((await requestReset()).status).toBe(200);
  const token = await tokenFor("reset");
  const stale = await db.authEmailToken.findFirstOrThrow();
  const password = (await db.account.findFirstOrThrow({ where: { userId: user.userId } })).password;

  await db.user.update({ where: { id: user.userId }, data: { email: "changed@example.com" } });
  expect(await db.session.count()).toBe(0);
  expect(await db.authEmailToken.count()).toBe(0);
  expect(await db.projectTerminalToken.count({ where: { revokedAt: null } })).toBe(0);
  expect(await db.herdrDevice.count({ where: { revokedAt: null } })).toBe(0);
  expect((await apiRequest(me, "/me", { cookie: user.cookie })).status).toBe(401);
  for (const call of Object.values(credentials)) expect((await call()).status).toBe(401);
  expect((await reset(token)).status).toBe(400);
  // Even a stale row left in storage cannot change the credential for a newer verified address.
  await db.user.update({ where: { id: user.userId }, data: { emailVerified: true } });
  await db.authEmailToken.create({ data: stale });
  expect((await reset(token)).status).toBe(400);
  expect(await db.account.findFirstOrThrow({ where: { userId: user.userId } })).toMatchObject({
    password,
  });
});

it("consumes one reset and revokes every credential for that user only", async () => {
  const user = await createSignedInUser(db, email);
  const second = sessionCookie(await signIn());
  const credentials = await issueCredentials(user);
  const other = await createSignedInUser(db, "second@example.com");
  const otherCredentials = await issueCredentials(other);

  expect((await requestReset()).status).toBe(200);
  const expired = await tokenFor("reset");
  const stored = await db.authEmailToken.findFirstOrThrow({ where: { kind: "reset" } });
  expect(stored.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(30 * 60_000);
  expect(stored.digest).toBe(createHash("sha256").update(expired).digest("hex"));
  await db.authEmailToken.updateMany({
    where: { kind: "reset" },
    data: { expiresAt: new Date(0) },
  });
  expect((await reset(expired)).status).toBe(400);
  expect(await db.session.count({ where: { userId: user.userId } })).toBe(2);

  await deleteCapturedMail("reset", email);
  expect((await requestReset()).status).toBe(200);
  const token = await tokenFor("reset");
  const attempts = await Promise.all([reset(token), reset(token)]);
  expect(attempts.map(({ status }) => status).sort()).toEqual([200, 400]);
  expect(await db.session.count({ where: { userId: user.userId } })).toBe(0);
  for (const cookie of [user.cookie, second]) {
    expect((await apiRequest(me, "/me", { cookie })).status).toBe(401);
  }
  for (const call of Object.values(credentials)) expect((await call()).status).toBe(401);
  expect((await apiRequest(me, "/me", { cookie: other.cookie })).status).toBe(200);
  expect((await otherCredentials.tasks()).status).toBe(200);
  expect((await otherCredentials.timer()).status).toBe(200);
  expect((await otherCredentials.device()).status).toBe(204);
  expect((await signIn()).status).toBe(401);
  expect(sessionCookie(await signIn(newPassword))).toBeDefined();
});

it("rolls back token use and password and session changes if credential revocation fails", async () => {
  const user = await createSignedInUser(db, email);
  expect((await requestReset()).status).toBe(200);
  const token = await tokenFor("reset");
  const password = (await db.account.findFirstOrThrow({ where: { userId: user.userId } })).password;

  const failingDb = new Proxy(db, {
    get(target, property, receiver) {
      if (property !== "$transaction") return Reflect.get(target, property, receiver);
      return (run: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
        db.$transaction((tx) =>
          run(
            new Proxy(tx, {
              get(client, key, self) {
                if (key !== "herdrDevice") return Reflect.get(client, key, self);
                return {
                  updateMany: () => {
                    throw new Error("Synthetic revocation failure");
                  },
                };
              },
            }),
          ),
        );
    },
  });
  const result = await authRequest("/reset-password", {
    auth: createAuth(getAuthEnv(), failingDb),
    body: { token, newPassword },
  });
  expect(result.status).toBe(500);
  expect(await db.authEmailToken.count()).toBe(1);
  expect(await db.account.findFirstOrThrow({ where: { userId: user.userId } })).toMatchObject({
    password,
  });
  expect((await apiRequest(me, "/me", { cookie: user.cookie })).status).toBe(200);
  expect((await reset(token)).status).toBe(200);
});
