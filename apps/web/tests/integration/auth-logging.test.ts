import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import type { PrismaClient } from "@/generated/prisma/client";
import { createAuth } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getAuthEnv } from "@/lib/env/server";
import { authRequest, BASE_URL, SESSION_COOKIE, sessionCookie } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();
const EMAIL = "owner@example.com";
const PASSWORD = "correct-horse-battery-staple";
const WRONG_PASSWORD = "wrong-password-0000000";
const METHODS = ["log", "info", "warn", "error", "debug"] as const;

let spies: MockInstance[] = [];
let ipCounter = 0;
function nextIp(): string {
  ipCounter++;
  return `198.51.100.${ipCounter % 250}`;
}

/** All console output of the test, as one string. */
function output(): string {
  return spies
    .flatMap((spy) => spy.mock.calls)
    .map((args) =>
      args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "),
    )
    .join("\n");
}

/** Session tokens and cookie values from the responses. */
const secrets: string[] = [];
async function remember(res: Response): Promise<Response> {
  const cookie = sessionCookie(res);
  if (cookie) {
    const value = cookie.slice(SESSION_COOKIE.length + 1);
    secrets.push(value, decodeURIComponent(value).split(".")[0]!);
  }
  const body = await res.clone().text();
  expect(body).not.toContain(PASSWORD);
  expect(body).not.toMatch(/"password"/i);
  const token = /"token":"([^"]+)"/.exec(body)?.[1];
  if (token) secrets.push(token);
  return res;
}

function expectNoSensitiveOutput(): void {
  const text = output();
  expect(text).not.toContain(PASSWORD);
  expect(text).not.toContain(WRONG_PASSWORD);
  expect(text.toLowerCase()).not.toContain(EMAIL);
  expect(text).not.toContain(getAuthEnv().BETTER_AUTH_SECRET);
  for (const secret of secrets) {
    expect(text).not.toContain(secret);
  }
}

beforeEach(async () => {
  await resetTestDatabase(db);
  secrets.length = 0;
  spies = METHODS.map((method) => vi.spyOn(console, method).mockImplementation(() => {}));
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db.$disconnect();
});

describe("authentication logs", () => {
  it("contain no password, email, secret or session token in the main flows", async () => {
    const signUp = () =>
      authRequest("/sign-up/email", {
        body: { email: EMAIL, password: PASSWORD, name: "Owner" },
        ip: nextIp(),
      });
    expect((await remember(await signUp())).status).toBe(200);
    expect((await remember(await signUp())).status).toBe(422);
    const notAllowed = await authRequest("/sign-up/email", {
      body: { email: "stranger@example.com", password: PASSWORD, name: "Stranger" },
      ip: nextIp(),
    });
    expect((await remember(notAllowed)).status).toBe(403);

    const failed = await authRequest("/sign-in/email", {
      body: { email: EMAIL, password: WRONG_PASSWORD },
      ip: nextIp(),
    });
    expect((await remember(failed)).status).toBe(401);
    const unknown = await authRequest("/sign-in/email", {
      body: { email: "nobody@example.com", password: WRONG_PASSWORD },
      ip: nextIp(),
    });
    expect((await remember(unknown)).status).toBe(401);
    const ok = await remember(
      await authRequest("/sign-in/email", {
        body: { email: EMAIL, password: PASSWORD },
        ip: nextIp(),
      }),
    );
    expect(ok.status).toBe(200);
    const cookie = sessionCookie(ok)!;

    const session = await authRequest("/get-session", { method: "GET", cookie, ip: nextIp() });
    expect((await remember(session)).status).toBe(200);
    const signOut = await authRequest("/sign-out", { cookie, origin: BASE_URL, ip: nextIp() });
    expect(signOut.status).toBe(200);

    expect(secrets.length).toBeGreaterThan(0);
    const text = output();
    // The logs go through safeAuthLog: the hook rejection (onAPIError) and the sign-in failures.
    expect(text).toContain("[better-auth] API error 403: Registration is not allowed");
    expect(text).toContain("[better-auth] Invalid password");
    expect(text).toContain("[better-auth] User not found");
    // No output bypasses safeAuthLog (the default Better Auth logger writes "[Better Auth]:").
    expect(text).not.toContain("[Better Auth]");
    expect(text).not.toContain("stranger@example.com");
    expectNoSensitiveOutput();
  });

  it("go through the safe logger and remove emails from messages", async () => {
    await remember(
      await authRequest("/sign-up/email", {
        body: { email: EMAIL, password: PASSWORD, name: "Owner" },
        ip: nextIp(),
      }),
    );
    // An untrusted callbackURL is logged by Better Auth with the URL in the message.
    const res = await authRequest("/sign-in/email", {
      body: {
        email: EMAIL,
        password: PASSWORD,
        callbackURL: `https://evil.example/?u=${EMAIL}`,
      },
      origin: BASE_URL,
      ip: nextIp(),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "INVALID_CALLBACK_URL" });

    const text = output();
    expect(text).toContain("[better-auth] Invalid callbackURL: https://evil.example/?u=[email]");
    expect(text).not.toContain("[Better Auth]");
    expectNoSensitiveOutput();
  });

  it("log a bootstrap failure with the error code only", async () => {
    // Fails the bootstrap transaction with an error message that contains user data.
    const failingDb = new Proxy(db, {
      get(target, property, receiver) {
        if (property === "workspace") {
          return {
            findFirst: () => {
              throw new Error(`bootstrap failed for ${EMAIL} with ${PASSWORD}`);
            },
          };
        }
        if (property === "$transaction") {
          return (fn: unknown, ...rest: unknown[]) =>
            typeof fn === "function"
              ? target.$transaction(
                  (tx) =>
                    (fn as (tx: unknown) => Promise<unknown>)(
                      new Proxy(tx, {
                        get(txTarget, txProperty, txReceiver) {
                          if (txProperty === "workspace") {
                            return {
                              findFirst: () => {
                                throw new Error(`bootstrap failed for ${EMAIL} with ${PASSWORD}`);
                              },
                            };
                          }
                          return Reflect.get(txTarget, txProperty, txReceiver);
                        },
                      }),
                    ),
                  ...(rest as []),
                )
              : (target.$transaction as (...a: unknown[]) => unknown)(fn, ...rest);
        }
        return Reflect.get(target, property, receiver);
      },
    }) as PrismaClient;
    const auth = createAuth(getAuthEnv(), failingDb);

    const res = await remember(
      await authRequest("/sign-up/email", {
        body: { email: EMAIL, password: PASSWORD, name: "Owner" },
        ip: nextIp(),
        auth,
      }),
    );
    // The bootstrap runs after the commit and never fails the sign-up.
    expect(res.status).toBe(200);
    expect(await db.user.count()).toBe(1);
    expect(await db.workspace.count()).toBe(0);

    const text = output();
    expect(text).toContain("Personal workspace bootstrap failed.");
    expect(text).toContain('{"code":"Error"}');
    expect(text).not.toContain("bootstrap failed for");
    expectNoSensitiveOutput();
  });
});
