import { createHash, randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import * as passwordCrypto from "better-auth/crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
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

vi.mock("better-auth/crypto", async (importOriginal) => {
  const crypto = await importOriginal<typeof passwordCrypto>();
  return { ...crypto, verifyPassword: vi.fn(crypto.verifyPassword) };
});

vi.mock("node:timers/promises", async (importOriginal) => {
  const timers = await importOriginal<typeof import("node:timers/promises")>();
  return { ...timers, setTimeout: vi.fn(timers.setTimeout) };
});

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

it("rejects control characters at registration and activation and saves the trimmed name", async () => {
  expect((await signUp(PASSWORD, "Bad\nname")).status).toBe(400);
  expect(await db.user.count()).toBe(0);
  expect((await signUp(PASSWORD, "  Valid name  ")).status).toBe(200);
  expect((await db.user.findUniqueOrThrow({ where: { email } })).name).toBe("");
  const token = await tokenFor("verify");
  await deleteCapturedMail("verify", email);
  const activate = (name: string) =>
    authRequest("/verify-email", {
      origin: BASE_URL,
      body: { token, newPassword, name },
    });
  expect((await activate("Bad\u007fname")).status).toBe(400);
  expect((await activate("  Valid 🌱  ")).status).toBe(200);
  expect((await db.user.findUniqueOrThrow({ where: { email } })).name).toBe("Valid 🌱");
});

it("requires the exact Origin to activate an account without cookies or Fetch Metadata", async () => {
  const body = {
    token: randomBytes(32).toString("base64url"),
    newPassword,
    name: "Owner",
  };
  for (const origin of [undefined, "https://other.example.invalid"]) {
    const response = await authRequest("/verify-email", { origin, body });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "INVALID_ORIGIN" });
  }
  const response = await authRequest("/verify-email", { origin: BASE_URL, body });
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ code: "INVALID_TOKEN" });
});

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

it.each(["new", "pending", "verified"])(
  "delays successful registration for a %s address and defers mail",
  async (state) => {
    if (state !== "new") {
      expect((await signUp()).status).toBe(200);
      if (state === "verified") await verifyCapturedEmail(email);
      await deleteCapturedMail("verify", email);
    }

    const queued: (() => Promise<void>)[] = [];
    // Let the first timer return early to check that the handler waits again.
    vi.mocked(delay).mockResolvedValueOnce(undefined);
    const started = performance.now();
    const response = await authRequest("/sign-up/email", {
      body: { email, name: "Owner" },
      scheduleMail: (task) => queued.push(task),
    }).finally(() => vi.mocked(delay).mockReset());

    expect(performance.now() - started).toBeGreaterThanOrEqual(500);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: true });
    await expect(readCapturedMail("verify", email)).rejects.toMatchObject({ code: "ENOENT" });
    expect(queued).toHaveLength(state === "verified" ? 0 : 1);
    for (const task of queued) {
      await task();
      expect(await tokenFor("verify")).toMatch(/^[\w-]{43}$/);
    }
  },
);

it.each(["new", "pending", "verified", "private pending"])(
  "shares the activation address limit across registration and resend for a %s address",
  async (state) => {
    const auth = createAuth(
      { ...getAuthEnv(), AUTH_TRUSTED_PROXY: state === "private pending" ? "none" : "vercel" },
      db,
    );
    const signupPath = "/sign-up/email";
    const resendPath = "/send-verification-email";
    const request = async (path: string, address: string, lastOctet: number) => {
      const response = await authRequest(path, {
        auth,
        body: { email: address, name: "Owner" },
        ip: `192.0.2.${lastOctet}`,
      });
      return {
        status: response.status,
        headers: [...response.headers],
        body: await response.text(),
      };
    };

    const first = await request(state === "new" ? resendPath : signupPath, email, 1);
    expect(first).toMatchObject({ status: 200, body: '{"status":true}' });
    if (state === "verified") {
      await verifyCapturedEmail(email);
      await deleteCapturedMail("verify", email);
    }
    expect(await request(resendPath, email.toUpperCase(), 2)).toEqual(first);
    expect(await request(resendPath, email, 3)).toEqual(first);

    const pending = state === "pending" || state === "private pending";
    const token = pending ? await tokenFor("verify") : null;
    if (token) await deleteCapturedMail("verify", email);
    const stored = await db.authEmailToken.findMany();
    expect(stored).toHaveLength(pending ? 1 : 0);

    for (const ip of [4, 5, 6]) {
      expect(await request(signupPath, email.toUpperCase(), ip)).toEqual(first);
    }
    expect(await request(resendPath, email, 7)).toEqual(first);
    expect(await db.authEmailToken.findMany()).toEqual(stored);
    await expect(readCapturedMail("verify", email)).rejects.toMatchObject({ code: "ENOENT" });
    if (token) expect((await verify(token)).status).toBe(200);
    if (state === "new") {
      const { id, emailVerified } = await db.user.findUniqueOrThrow({ where: { email } });
      expect(emailVerified).toBe(false);
      await db.rateLimit.updateMany({
        where: { key: { startsWith: "private-credential|activation|" } },
        data: { lastRequest: { decrement: 61_000 } },
      });
      expect(await request(resendPath, email, 8)).toEqual(first);
      const resentToken = await tokenFor("verify");
      expect((await verify(resentToken)).status).toBe(200);
      expect(await db.user.findUnique({ where: { id } })).toMatchObject({ emailVerified: true });
    }
    expect(await db.user.count()).toBe(1);
  },
);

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

describe.each(["/send-verification-email", "/request-password-reset"])("%s", (path) => {
  it.each(["new", "pending", "verified"])(
    "delays a successful response for a %s address",
    async (state) => {
      if (state !== "new") {
        expect((await signUp()).status).toBe(200);
        if (state === "verified") await verifyCapturedEmail(email);
      }

      vi.mocked(delay).mockResolvedValueOnce(undefined);
      const started = performance.now();
      const response = await authRequest(path, { body: { email } }).finally(() =>
        vi.mocked(delay).mockReset(),
      );

      expect(performance.now() - started).toBeGreaterThanOrEqual(500);
      expect(response.status).toBe(200);
    },
  );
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
    const known = await request(email, 1);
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
    const limitedStatus = path === "/request-password-reset" ? 429 : 200;
    expect((await request(email, 5)).status).toBe(limitedStatus);
    for (const ip of [6, 7])
      expect((await request("unknown@example.invalid", ip)).status).toBe(200);
    expect((await request("unknown@example.invalid", 8)).status).toBe(limitedStatus);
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

it("rejects sign-in when reset commits after password verification", async () => {
  const { userId } = await createSignedInUser(db, email);
  expect((await requestReset()).status).toBe(200);
  const token = await tokenFor("reset");
  let markVerified!: (valid: boolean) => void;
  let resume!: () => void;
  const verified = new Promise<boolean>((resolve) => {
    markVerified = resolve;
  });
  const paused = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const { verifyPassword } = await vi.importActual<typeof passwordCrypto>("better-auth/crypto");
  const verifier = vi
    .mocked(passwordCrypto.verifyPassword)
    .mockImplementationOnce(async (input) => {
      const valid = await verifyPassword(input);
      markVerified(valid);
      await paused;
      return valid;
    });

  const signInResponse = signIn();
  try {
    const valid = await Promise.race([
      verified,
      signInResponse.then(() => {
        throw new Error("Sign-in finished before the password check paused");
      }),
    ]);
    expect(valid).toBe(true);
    expect((await reset(token)).status).toBe(200);
  } finally {
    resume();
    await signInResponse;
    verifier.mockReset();
  }
  const response = await signInResponse;
  expect(response.status).toBe(401);
  expect(sessionCookie(response)).toBeUndefined();
  expect(await db.session.count({ where: { userId } })).toBe(0);
});

it.each(["Herdr device", "project token"])(
  "rejects %s issuance with a session principal from before reset",
  async (kind) => {
    const user = await createSignedInUser(db, email);
    const principal = await requireAuth(cookieHeaders(user.cookie));
    const { id: workspaceId } = await db.workspace.findFirstOrThrow({
      where: { ownerId: user.userId },
    });
    const { id: projectId } = await db.project.create({
      data: { workspaceId, name: "Fixture", creationKey: randomUUID() },
    });
    expect((await requestReset()).status).toBe(200);
    expect((await reset(await tokenFor("reset"))).status).toBe(200);

    const issuance =
      kind === "Herdr device"
        ? enrollHerdrDevice(principal, workspaceId)
        : issueProjectTerminalToken(principal, workspaceId, projectId, {
            purpose: "TASK_READ",
            control: false,
          });
    await expect(issuance).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    expect(await db.herdrDevice.count()).toBe(0);
    expect(await db.projectTerminalToken.count()).toBe(0);
  },
);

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
