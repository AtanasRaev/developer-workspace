import { signJWT, verifyJWT } from "better-auth/crypto";
import { afterAll, beforeEach, expect, it } from "vitest";
import { getDb } from "@/lib/db";
import { getAuthEnv } from "@/lib/env/server";
import {
  authRequest,
  BASE_URL,
  readCapturedMail,
  sessionCookie,
  verifyCapturedEmail,
} from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { PASSWORD } from "../setup/users";

const db = getDb();
const email = "owner@example.com";
const newPassword = `${PASSWORD}-replacement`;

beforeEach(() => resetTestDatabase(db));
afterAll(() => db.$disconnect());

function signUp() {
  return authRequest("/sign-up/email", { body: { email, password: PASSWORD, name: "Owner" } });
}

function signIn(password = PASSWORD) {
  return authRequest("/sign-in/email", { body: { email, password } });
}

function verify(token: string | null) {
  return authRequest("/verify-email", { origin: BASE_URL, body: { token } });
}

async function tokenFor(kind: "verify" | "reset") {
  const link = await readCapturedMail(kind, email);
  expect(link.search).toBe("");
  return new URLSearchParams(link.hash.slice(1)).get("token")!;
}

it("binds verification to the user and expiry, then permits only one use", async () => {
  const signup = await signUp();
  expect(signup.status).toBe(200);
  expect(sessionCookie(signup)).toBeUndefined();
  expect((await signIn()).status).toBe(403);
  expect(await db.workspace.count()).toBe(0);
  expect(await db.session.count()).toBe(0);

  const token = await tokenFor("verify");
  const { id } = await db.user.findUniqueOrThrow({ where: { email } });
  const secret = getAuthEnv().BETTER_AUTH_SECRET;
  const claims = await verifyJWT(token, secret);
  expect(claims).toMatchObject({ email, userId: id });
  expect(claims!.exp! - claims!.iat!).toBe(24 * 60 * 60);
  const expired = await verify(await signJWT({ email, userId: id }, secret, -1));
  expect(await expired.json()).toMatchObject({ code: "TOKEN_EXPIRED" });
  const wrongUser = await verify(await signJWT({ email, userId: crypto.randomUUID() }, secret));
  expect(await wrongUser.json()).toMatchObject({ code: "INVALID_TOKEN" });
  const attempts = await Promise.all([verify(token), verify(token)]);
  expect(attempts.map(({ status }) => status).sort()).toEqual([200, 400]);
  expect((await verify(token)).status).toBe(400);
  expect(await db.session.count()).toBe(0);
  expect(sessionCookie(await signIn())).toBeDefined();
  expect(await db.workspace.count()).toBe(1);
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

it("rejects expired reset tokens and consumes a valid token while revoking every session", async () => {
  await signUp();
  await verifyCapturedEmail(email);
  const first = sessionCookie(await signIn());
  const second = sessionCookie(await signIn());
  expect(first).toBeDefined();
  expect(second).toBeDefined();
  const request = () => authRequest("/request-password-reset", { body: { email } });
  const reset = (token: string) => authRequest("/reset-password", { body: { token, newPassword } });

  expect((await request()).status).toBe(200);
  const expired = await tokenFor("reset");
  const stored = await db.verification.findFirstOrThrow();
  expect(stored.expiresAt.getTime() - stored.createdAt.getTime()).toBeLessThanOrEqual(30 * 60_000);
  expect(stored.identifier).not.toContain(expired);
  await db.verification.update({ where: { id: stored.id }, data: { expiresAt: new Date(0) } });
  expect((await reset(expired)).status).toBe(400);
  expect(await db.session.count()).toBe(2);

  expect((await request()).status).toBe(200);
  const token = await tokenFor("reset");
  const attempts = await Promise.all([reset(token), reset(token)]);
  expect(attempts.map(({ status }) => status).sort()).toEqual([200, 400]);
  expect(await db.session.count()).toBe(0);
  for (const cookie of [first, second]) {
    const session = await authRequest("/get-session", { method: "GET", cookie });
    expect(await session.json()).toBeNull();
  }
  expect((await signIn()).status).toBe(401);
  expect(sessionCookie(await signIn(newPassword))).toBeDefined();
  expect((await reset(token)).status).toBe(400);
});
