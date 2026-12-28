import { createHash, randomBytes, randomUUID } from "node:crypto";
import { PrismaPg } from "@prisma/adapter-pg";
import { Client } from "pg";
import { PrismaClient } from "@/generated/prisma/client";
import { assertConnectedToTestDatabase, databaseIdentity } from "../../prisma/db-target-guard";
import { grantTables, runtimeGrants, checkTableGrants } from "../../scripts/app-db-role";
import * as crypto from "better-auth/crypto";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST as change } from "@/app/api/v1/account/password/route";
import { POST as revoke } from "@/app/api/v1/account/sessions/revoke-others/route";
import { GET as me } from "@/app/api/v1/me/route";
import * as auth from "@/lib/auth";
import * as database from "@/lib/db";
import * as environment from "@/lib/env/server";
import { enrollHerdrDevice } from "@/modules/herdr/devices";
import * as locks from "@/modules/identity/account-lock";
import { issueProjectTerminalToken } from "@/modules/terminal-tokens";
import { requireAuth } from "@/modules/workspaces/authorization";
import { apiRequest } from "../setup/api-request";
import {
  authRequest,
  BASE_URL,
  PASSWORD,
  SESSION_COOKIE,
  readCapturedMail,
  sessionCookie,
} from "../setup/auth-request";
import { captureLogs } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";
import { cookieHeaders, createSignedInUser, type TestUser } from "../setup/users";

vi.mock("better-auth/crypto", { spy: true });

const db = database.getDb();
const email = "owner@example.com";
const newPassword = randomBytes(24).toString("base64url");
const wrong = randomBytes(24).toString("base64url");
const input = { currentPassword: PASSWORD, newPassword, revokeDevices: true };
const ip = "203.0.113.1";
const createUser = (address = email) => createSignedInUser(db, address);
const signIn = (password = PASSWORD) =>
  authRequest("/sign-in/email", { body: { email, password } });
const status = async (cookie: string | undefined) =>
  (await apiRequest(me, "/me", { cookie })).status;

beforeEach(() => resetTestDatabase(db));
afterEach(() => vi.restoreAllMocks());
afterAll(() => db.$disconnect());

const changePath = "/account/password";
const revokePath = "/account/sessions/revoke-others";

function post(
  handler: typeof change | typeof revoke,
  cookie?: string,
  body?: unknown,
  headers = {},
) {
  return apiRequest(handler, handler === change ? changePath : revokePath, {
    method: "POST",
    headers: {
      origin: BASE_URL,
      "content-type": "application/json",
      "x-forwarded-for": ip,
      ...headers,
    },
    cookie,
    body: JSON.stringify(body),
  });
}

async function resetLink() {
  expect((await authRequest("/request-password-reset", { body: { email } })).status).toBe(200);
  const link = await readCapturedMail("reset", email);
  return new URLSearchParams(link.hash.slice(1)).get("token")!;
}

async function issue(user: TestUser) {
  const principal = await requireAuth(cookieHeaders(user.cookie));
  const { id } = await db.workspace.findFirstOrThrow({ where: { ownerId: user.userId } });
  const project = await db.project.create({
    data: { workspaceId: id, name: "Fixture", creationKey: randomUUID() },
  });
  const { token } = await issueProjectTerminalToken(principal, id, project.id, {
    purpose: "TASK_READ",
    control: false,
  });
  const { credential } = await enrollHerdrDevice(principal, id);
  return { token, credential };
}

async function snapshot() {
  const rows = await Promise.all([
    db.account.findMany({ orderBy: { id: "asc" } }),
    db.session.findMany({ orderBy: { id: "asc" } }),
    db.authEmailToken.findMany({ orderBy: { digest: "asc" } }),
    db.projectTerminalToken.findMany({ orderBy: { id: "asc" } }),
    db.herdrDevice.findMany({ orderBy: { id: "asc" } }),
  ]);
  return createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

it.each([true, false])(
  "rotates only this cookie and applies revokeDevices=%s",
  async (revokeDevices) => {
    const user = await createUser();
    const original = await db.session.findFirstOrThrow();
    const second = sessionCookie(await signIn());
    const third = sessionCookie(await signIn());
    const other = await createUser("other@example.com");
    await issue(user);
    await issue(other);
    const link = await resetLink();
    const replacement = revokeDevices ? "ü".repeat(128) : newPassword.slice(0, 15);
    const response = await post(change, user.cookie, {
      ...input,
      newPassword: replacement,
      revokeDevices,
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      data: { sessions: 2, tokens: Number(revokeDevices), devices: Number(revokeDevices) },
    });
    const cookies = response.headers.getSetCookie();
    expect(cookies).toHaveLength(1);
    for (const flag of ["HttpOnly", "Path=/", "SameSite=Lax", original.expiresAt.toUTCString()]) {
      expect(cookies[0]?.includes(flag)).toBe(true);
    }
    expect(await status(sessionCookie(response))).toBe(200);
    for (const cookie of [user.cookie, second, third]) expect(await status(cookie)).toBe(401);
    expect(await status(other.cookie)).toBe(200);
    const retained = await db.session.findUniqueOrThrow({ where: { id: original.id } });
    expect(retained.expiresAt).toEqual(original.expiresAt);
    expect(retained.token === original.token).toBe(false);
    for (const { userId } of [user, other]) {
      const where = { userId, revokedAt: null };
      const remaining = userId === user.userId && revokeDevices ? 0 : 1;
      expect(await db.herdrDevice.count({ where })).toBe(remaining);
      expect(await db.projectTerminalToken.count({ where })).toBe(remaining);
    }
    expect(await db.authEmailToken.count()).toBe(0);
    expect(
      (await authRequest("/reset-password", { body: { token: link, newPassword: wrong } })).status,
    ).toBe(400);
    expect((await signIn()).status).toBe(401);
    expect((await signIn(replacement)).status).toBe(200);
  },
  15000,
);

it("ends only the other sessions without a password, refresh or device change", async () => {
  const user = await createUser();
  await issue(user);
  await resetLink();
  const other = await createUser("other@example.com");
  const before = await snapshot();
  const second = sessionCookie(await signIn());
  const result = await post(revoke, user.cookie);
  expect(await result.json()).toEqual({ data: { sessions: 1 } });
  expect(result.headers.has("set-cookie")).toBe(false);
  expect(await snapshot()).toBe(before);
  expect(await status(second)).toBe(401);
  expect(await status(user.cookie)).toBe(200);
  expect(await status(other.cookie)).toBe(200);
  expect(await (await post(revoke, user.cookie)).json()).toEqual({ data: { sessions: 0 } });
});

it("requires a web session, the exact Origin, a trusted address and bounded input", async () => {
  const user = await createUser();
  const { token } = await issue(user);
  const before = await snapshot();
  for (const handler of [change, revoke]) {
    const bearer = { authorization: `Bearer ${token}` };
    expect((await post(handler, undefined, input, bearer)).status).toBe(401);
    expect((await post(handler, user.cookie, input, bearer)).status).toBe(400);
    expect((await post(handler, user.cookie, input, { origin: BASE_URL + "/" })).status).toBe(403);
    expect((await post(handler, user.cookie, input, { "x-forwarded-for": "bad" })).status).toBe(
      400,
    );
    expect((await post(handler, user.cookie, "x".repeat(4096))).status).toBe(413);
  }
  for (const body of [
    { ...input, newPassword: "a".repeat(14) },
    { ...input, newPassword: "ü".repeat(129) },
    { ...input, newPassword: "🧭".repeat(65) },
    { ...input, revokeDevices: undefined },
    { ...input, revokeDevices: "false" },
    { ...input, extra: wrong },
  ]) {
    const response = await post(change, user.cookie, body);
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe("VALIDATION_ERROR");
    expect(response.headers.has("set-cookie")).toBe(false);
  }
  expect(await snapshot()).toBe(before);
});

it("keeps the session after wrong or equal passwords and does not create missing credentials", async () => {
  const { cookie } = await createUser();
  for (const [currentPassword, replacement, code] of [
    [wrong, wrong, "WRONG_CURRENT_PASSWORD"],
    [PASSWORD, PASSWORD, "PASSWORD_UNCHANGED"],
    [
      PASSWORD,
      Array.from(PASSWORD, (c) => String.fromCodePoint(c.charCodeAt(0) + 0xfee0)).join(""),
      "PASSWORD_UNCHANGED",
    ],
    [PASSWORD, newPassword, "WRONG_CURRENT_PASSWORD"],
  ] as const) {
    if (replacement === newPassword) await db.account.deleteMany();
    const before = await snapshot();
    const response = await post(change, cookie, {
      ...input,
      currentPassword,
      newPassword: replacement,
    });
    expect(response.status).toBe(400);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(await response.json()).toEqual({
      error: {
        code,
        requestId: response.headers.get("x-request-id"),
        message: "The password could not be changed.",
      },
    });
    expect(await snapshot()).toBe(before);
    expect(await status(cookie)).toBe(200);
  }
});

it("limits verification per account and address without blocking sign-in, reset or session removal", async () => {
  const user = await createUser();
  const other = await createUser("other@example.com");
  const check = vi.mocked(crypto.verifyPassword).mockClear();
  const attempt = (cookie: string, address: string) =>
    post(
      change,
      cookie,
      { ...input, currentPassword: wrong },
      {
        "x-forwarded-for": address,
        "x-devws-client-ip": randomUUID(),
      },
    );
  for (let index = 0; index < 5; index++) expect((await attempt(user.cookie, ip)).status).toBe(400);
  expect((await attempt(user.cookie, "192.0.2.1")).status).toBe(429);
  expect((await attempt(other.cookie, "::ffff:" + ip)).status).toBe(429);
  expect(check).toHaveBeenCalledTimes(5);
  expect((await attempt(other.cookie, "192.0.2.1")).status).toBe(400);
  expect((await signIn()).status).toBe(200);
  expect((await post(revoke, user.cookie)).status).toBe(200);
  const token = await resetLink();
  expect((await authRequest("/reset-password", { body: { token, newPassword } })).status).toBe(200);
}, 15000);

it("limits session removal per account and IPv6 network", async () => {
  const user = await createUser();
  const other = await createUser("other@example.com");
  const attempt = (cookie: string, address: string) =>
    post(revoke, cookie, undefined, { "x-forwarded-for": address });
  for (let i = 1; i <= 30; i++)
    expect((await attempt(user.cookie, "2001:db8::" + i)).status).toBe(200);
  expect((await attempt(user.cookie, ip)).status).toBe(429);
  expect((await attempt(other.cookie, "2001:db8:0:0:1::1")).status).toBe(429);
  expect((await attempt(other.cookie, ip)).status).toBe(200);
}, 15000);

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it.each(["after refresh", "before lookup"] as const)(
  "loses the new cookie when a late session response waits %s",
  async (order) => {
    const user = await createUser();
    const day = 24 * 60 * 60 * 1000;
    await db.session.update({
      where: { id: (await db.session.findFirstOrThrow()).id },
      data: { expiresAt: new Date(Date.now() + 5 * day) },
    });
    const other = sessionCookie(await signIn());
    expect(await status(other)).toBe(200);
    const store = new Map([[SESSION_COOKIE, user.cookie]]);
    function applyCookies(response: Response) {
      for (const header of response.headers.getSetCookie()) {
        const pair = header.split(";", 1)[0]!;
        const name = pair.split("=", 1)[0]!;
        if (/;\s*Max-Age=0(?:;|$)/i.test(header)) store.delete(name);
        else store.set(name, pair);
      }
    }

    const paused = signal();
    const resume = signal();
    const api = auth.getAuth().api;
    const getSession = api.getSession;
    vi.spyOn(api, "getSession").mockImplementationOnce(async (options) => {
      if (order === "before lookup") {
        paused.resolve();
        await resume.promise;
      }
      const result = await getSession(options);
      if (order === "after refresh") {
        paused.resolve();
        await resume.promise;
      }
      return result;
    });
    const pending = apiRequest(me, "/me", { cookie: user.cookie });
    let changeResponse: Response;
    try {
      await Promise.race([
        paused.promise,
        pending.then(() => {
          throw new Error("Session request finished before the pause.");
        }),
      ]);
      changeResponse = await post(change, user.cookie, input);
      expect(changeResponse.status).toBe(200);
      applyCookies(changeResponse);
    } finally {
      resume.resolve();
    }
    const late = await pending;
    const refreshed = order === "after refresh";
    expect(late.status).toBe(refreshed ? 200 : 401);
    applyCookies(late);
    expect(store.get(SESSION_COOKIE) === (refreshed ? user.cookie : undefined)).toBe(true);
    expect(await status([...store.values()].join("; "))).toBe(401);
    expect(await status(user.cookie)).toBe(401);
    expect(await status(other)).toBe(401);
    expect((await signIn()).status).toBe(401);
    expect(await db.session.count({ where: { userId: user.userId } })).toBe(1);
    expect(await status(sessionCookie(changeResponse))).toBe(200);
    const signedIn = await signIn(newPassword);
    expect(signedIn.status).toBe(200);
    expect(await status(sessionCookie(signedIn))).toBe(200);
  },
  15000,
);

// Pause the delayed request after authentication, just before it locks the account
// (or tries to delete the session for sign-out). Let the other request commit.
for (const action of [
  "reset",
  "change",
  "sign-in",
  "sign-out",
  "revoke-others",
  "same-session revoke",
] as const) {
  it.each([true, false])("serializes " + action + " with change first=%s", async (changeFirst) => {
    const { cookie } = await createUser();
    const otherCookie = action === "revoke-others" ? sessionCookie(await signIn()) : undefined;
    const token = action === "reset" ? await resetLink() : undefined;
    const ready = signal();
    const gate = signal();
    const pause = async () => {
      ready.resolve();
      await gate.promise;
    };
    let signOutDb = db;
    if (action === "sign-out" && changeFirst) {
      signOutDb = db.$extends({
        query: {
          session: {
            async $allOperations({ operation, args, query }) {
              if (operation === "delete" || operation === "deleteMany") await pause();
              return query(args);
            },
          },
        },
      }) as unknown as typeof db;
    } else {
      const lock = locks.lockAccount;
      vi.spyOn(locks, "lockAccount").mockImplementationOnce(async (tx, id) => {
        await pause();
        return lock(tx, id);
      });
    }
    const changeRequest = () => post(change, cookie, input);
    const otherRequest = () => {
      switch (action) {
        case "reset":
          return authRequest("/reset-password", { body: { token, newPassword: wrong } });
        case "change":
          return post(change, cookie, { ...input, newPassword: wrong });
        case "sign-in":
          return signIn();
        case "sign-out":
          return authRequest("/sign-out", {
            cookie,
            origin: BASE_URL,
            auth: auth.createAuth(environment.getAuthEnv(), signOutDb),
          });
        case "revoke-others":
          return post(revoke, otherCookie);
        case "same-session revoke":
          return post(revoke, cookie);
      }
    };
    const delayed = changeFirst ? otherRequest() : changeRequest();
    const first = await (async () => {
      try {
        await Promise.race([
          ready.promise,
          delayed.then(() => {
            throw new Error("Missing synchronization point");
          }),
        ]);
        return await (changeFirst ? changeRequest() : otherRequest());
      } finally {
        gate.resolve();
      }
    })();
    const second = await delayed;
    expect(first.status).toBe(200);
    const both = changeFirst
      ? action === "sign-out"
      : action === "sign-in" || action === "same-session revoke";
    expect(second.status).toBe(both ? 200 : changeFirst && action === "reset" ? 400 : 401);
    if (!both) expect(second.headers.has("set-cookie")).toBe(false);
    expect(await status(cookie)).toBe(401);
    const changed = changeFirst || both;
    const kept = changed
      ? sessionCookie(changeFirst ? first : second)
      : action === "change"
        ? sessionCookie(first)
        : otherCookie;
    expect(await db.session.count()).toBe(kept ? 1 : 0);
    if (kept) expect(await status(kept)).toBe(200);
    if (!changeFirst && action === "sign-in") expect(await status(sessionCookie(first))).toBe(401);
    if (changeFirst && otherCookie) expect(await status(otherCookie)).toBe(401);
    const winner = changed
      ? newPassword
      : action === "change" || action === "reset"
        ? wrong
        : PASSWORD;
    if (winner !== PASSWORD) expect((await signIn()).status).toBe(401);
    expect((await signIn(winner)).status).toBe(200);
  });
}

it.each(["address version", "credential", "expiry"] as const)(
  "rechecks the %s under the lock",
  async (field) => {
    const { cookie } = await createUser();
    const lock = locks.lockAccount;
    const hash = await crypto.hashPassword(wrong);
    vi.spyOn(locks, "lockAccount").mockImplementationOnce(async (tx, id) => {
      if (field === "credential") await db.account.updateMany({ data: { password: hash } });
      if (field === "expiry") await db.session.updateMany({ data: { expiresAt: new Date(0) } });
      const user = await lock(tx, id);
      return user && field === "address version"
        ? { ...user, addressVersion: user.addressVersion + 1 }
        : user;
    });
    const result = await post(change, cookie, input);
    expect(result.status).toBe(401);
    expect(result.headers.has("set-cookie")).toBe(false);
    expect((await signIn(field === "credential" ? wrong : PASSWORD)).status).toBe(200);
  },
);

it("rolls back after each write and never sends a cookie on failure", async () => {
  const user = await createUser();
  await issue(user);
  await resetLink();
  expect((await signIn()).status).toBe(200);
  const before = await snapshot();
  const writes = [
    "Account.updateMany",
    "Session.deleteMany",
    "ProjectTerminalToken.updateMany",
    "HerdrDevice.updateMany",
    "AuthEmailToken.deleteMany",
    "Session.update",
  ];
  for (const point of [...writes, "revoke-others"]) {
    await db.rateLimit.deleteMany();
    let injected = false;
    const client = db.$extends({
      query: {
        $allModels: {
          async $allOperations({ model, operation, args, query }) {
            const result = await query(args);
            if (
              model + "." + operation ===
              (point === "revoke-others" ? "Session.deleteMany" : point)
            ) {
              injected = true;
              throw new Error("Write failed");
            }
            return result;
          },
        },
      },
    });
    const spy = vi.spyOn(database, "getDb").mockReturnValue(client as unknown as typeof db);
    const result =
      point === "revoke-others"
        ? await post(revoke, user.cookie)
        : await post(change, user.cookie, input);
    spy.mockRestore();
    expect(injected, point).toBe(true);
    expect(result.status).toBe(500);
    expect(result.headers.has("set-cookie")).toBe(false);
    expect(await snapshot()).toBe(before);
  }
});

it("returns the committed change without another read", async () => {
  const { cookie } = await createUser();
  let rotated = false;
  let reads = 0;
  const client = db.$extends({
    query: {
      async $allOperations({ model, operation, args, query }) {
        if (rotated) {
          reads++;
          throw new Error("Database unavailable");
        }
        const result = await query(args);
        if (model === "Session" && operation === "update") rotated = true;
        return result;
      },
    },
  });
  const spy = vi.spyOn(database, "getDb").mockReturnValue(client as unknown as typeof db);
  const result = await post(change, cookie, input);
  spy.mockRestore();
  expect(rotated).toBe(true);
  expect(reads).toBe(0);
  expect(result.status).toBe(200);
  expect(await status(sessionCookie(result))).toBe(200);
});

it("keeps secrets out of logs, traces, errors and validation details", async () => {
  const user = await createUser();
  const { credential, token } = await issue(user);
  const link = await resetLink();
  const secrets = [PASSWORD, wrong, newPassword, credential, token, link, user.cookie];
  async function collect() {
    secrets.push((await db.account.findFirstOrThrow()).password!);
    secrets.push((await db.session.findFirstOrThrow()).token);
  }
  await collect();
  const logs = captureLogs();
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
  const trace = vi.spyOn(console, "trace").mockImplementation(() => {});
  const bodies: string[] = [];
  try {
    bodies.push(await (await post(change, user.cookie, { ...input, [token]: link })).text());
    bodies.push(
      await (await post(change, user.cookie, { ...input, currentPassword: wrong })).text(),
    );
    const fail = vi
      .spyOn(db.account, "findFirst")
      .mockRejectedValueOnce(new Error(secrets.join(" ")));
    const failure = await post(change, user.cookie, input);
    fail.mockRestore();
    expect(failure.status).toBe(500);
    bodies.push(await failure.text());
    const success = await post(change, user.cookie, input);
    expect(success.status).toBe(200);
    secrets.push(sessionCookie(success)!);
    await collect();
    bodies.push(await success.text());
    bodies.push(await (await post(revoke, sessionCookie(success))).text());
    const output =
      logs.text() + JSON.stringify([stderr.mock.calls, trace.mock.calls]) + bodies.join("");
    expect(secrets.some((value) => output.includes(value))).toBe(false);
  } finally {
    logs.restore();
    stderr.mockRestore();
    trace.mockRestore();
  }
});

it("ignores forwarding headers in private mode and keeps a browser-only cookie", async () => {
  const { cookie, userId } = await createUser();
  const counter = vi.spyOn(auth, "countAddressRequest");
  const origin = "https://app.example.com";
  const env = {
    ...environment.getAuthEnv(),
    BETTER_AUTH_URL: origin,
    AUTH_TRUSTED_PROXY: "none" as const,
    TRUSTED_PROXY_HOPS: 0,
  };
  vi.spyOn(environment, "getAuthEnv").mockReturnValue(env);
  vi.spyOn(auth, "getReadOnlySessionAuth").mockReturnValue(auth.createAuth(env, db, true));
  const result = await post(change, "__Host-" + cookie + "; better-auth.dont_remember=1", input, {
    origin,
    "x-forwarded-for": "bad",
  });
  expect(result.status).toBe(200);
  expect(/expires|max-age/i.test(result.headers.get("set-cookie")!)).toBe(false);
  const header = result.headers.get("set-cookie")!;
  expect(header.startsWith("__Host-better-auth.session_token=")).toBe(true);
  expect(header.includes("; Secure")).toBe(true);
  expect((await post(revoke, header.split(";")[0], undefined, { origin })).status).toBe(200);
  expect(counter.mock.calls.map(([, , scope, key, max]) => [scope, key, max])).toEqual([
    ["account/password/ip", "private", 30],
    ["account/password/user", userId, 5],
    ["account/revoke-others/ip", "private", 30],
    ["account/revoke-others/user", userId, 30],
  ]);
});

it("uses only the existing runtime table and column grants", async () => {
  const user = await createUser();
  await issue(user);
  await resetLink();
  await signIn();
  const connection = process.env.TEST_DATABASE_URL!;
  if (!["127.0.0.1", "::1", "localhost"].includes(databaseIdentity(connection).host)) {
    throw new Error("Runtime role test requires an isolated loopback test database.");
  }
  const operator = new Client(database.poolConfig(connection));
  const role = "test_password_" + randomBytes(10).toString("hex");
  await operator.connect();
  try {
    const { rows } = await operator.query("SELECT current_database() AS name");
    assertConnectedToTestDatabase(rows[0].name);
    await operator.query("CREATE ROLE " + role + " NOLOGIN");
    const url = new URL(connection);
    url.searchParams.set("options", "-c role=" + role);
    const runtime = new PrismaClient({
      adapter: new PrismaPg(database.poolConfig(url.toString())),
    });
    try {
      await operator.query("GRANT USAGE ON SCHEMA public TO " + role);
      await grantTables(operator, role, runtimeGrants);
      await checkTableGrants(operator, role, runtimeGrants);
      expect(await runtime.$queryRaw`SELECT current_user::text AS role`).toEqual([{ role }]);
      vi.spyOn(database, "getDb").mockReturnValue(runtime);
      expect((await post(revoke, user.cookie)).status).toBe(200);
      expect((await post(change, user.cookie, input)).status).toBe(200);
    } finally {
      await runtime.$disconnect();
      await operator.query("DROP OWNED BY " + role + "; DROP ROLE " + role);
    }
  } finally {
    await operator.end();
  }
});
