import { randomBytes } from "node:crypto";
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
import {
  authRequest,
  PASSWORD,
  BASE_URL,
  SESSION_COOKIE,
  sessionCookie,
  verifyCapturedEmail,
} from "../setup/auth-request";
import { withoutTime } from "../setup/logs";
import { resetTestDatabase } from "../setup/reset-db";

const db = getDb();
const EMAIL = "owner@example.com";
const WRONG_PASSWORD = randomBytes(24).toString("base64url");
const METHODS = ["log", "info", "warn", "error", "debug", "trace"] as const;
const SYNTHETIC_TOKEN = randomBytes(24).toString("base64url");
const DB_ERROR_SECRET = `invalid:${randomBytes(24).toString("base64url")}`;

let spies: MockInstance[] = [];
let ipCounter = 0;
function nextIp(): string {
  ipCounter++;
  return `198.51.100.${ipCounter % 250}`;
}

function text(arg: unknown): string {
  if (typeof arg === "string") return arg;
  if (arg instanceof Uint8Array) return Buffer.from(arg).toString("utf8");
  if (arg instanceof Error) return `${arg.name} ${arg.message} ${arg.stack ?? ""}`;
  return JSON.stringify(arg);
}

/** All console, stdout and stderr output of the test, as one string. */
function output(): string {
  return spies
    .flatMap((spy) => spy.mock.calls)
    .map((args) => (args as unknown[]).map(text).join(" "))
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

let stdoutSpy: MockInstance;

/** The JSON log lines of the logger (it writes to stdout), without the timestamp. */
function logLines(): Record<string, unknown>[] {
  return stdoutSpy.mock.calls
    .map((args) => text(args[0]))
    .join("")
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => withoutTime(JSON.parse(line) as Record<string, unknown>));
}

/** True if a log line has these fields. */
function hasLine(fields: Record<string, unknown>): boolean {
  return logLines().some((line) =>
    Object.entries(fields).every(
      ([key, value]) => JSON.stringify(line[key]) === JSON.stringify(value),
    ),
  );
}

function expectNoSensitiveOutput(): void {
  // No log line has an error object or a stack.
  for (const line of logLines()) {
    expect(line).not.toHaveProperty("err");
    expect(line).not.toHaveProperty("stack");
  }
  const text = output();
  expect(text).not.toContain(PASSWORD);
  expect(text).not.toContain(WRONG_PASSWORD);
  expect(text.toLowerCase()).not.toContain(EMAIL);
  expect(text).not.toContain(getAuthEnv().BETTER_AUTH_SECRET);
  expect(text).not.toContain(SYNTHETIC_TOKEN);
  expect(text).not.toContain(DB_ERROR_SECRET);
  expect(text).not.toContain("evil.example");
  // No stack traces and no raw better-call output.
  expect(text).not.toMatch(/\n\s+at /);
  expect(text).not.toContain("SERVER_ERROR:");
  for (const secret of secrets) {
    expect(text).not.toContain(secret);
  }
}

beforeEach(async () => {
  await resetTestDatabase(db);
  secrets.length = 0;
  stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
  spies = [
    ...METHODS.map((method) => vi.spyOn(console, method).mockImplementation(() => {})),
    stdoutSpy,
    vi.spyOn(process.stderr, "write").mockImplementation(() => true),
  ];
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
    expect((await remember(await signUp())).status).toBe(200);
    await verifyCapturedEmail(EMAIL);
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
    const auth = { level: "warn", component: "better-auth" };
    expect(
      hasLine({ ...auth, msg: "API error 403", details: [{ code: "SIGNUP_NOT_ALLOWED" }] }),
    ).toBe(true);
    expect(
      hasLine({ ...auth, msg: "API error 401", details: [{ code: "INVALID_EMAIL_OR_PASSWORD" }] }),
    ).toBe(true);
    expect(text).not.toContain("Registration is not allowed");
    expect(hasLine({ ...auth, msg: "Invalid password" })).toBe(true);
    expect(hasLine({ ...auth, msg: "User not found" })).toBe(true);
    // No output bypasses safeAuthLog (the default Better Auth logger writes "[Better Auth]:").
    expect(text).not.toContain("[Better Auth]");
    expect(text).not.toContain("stranger@example.com");
    expectNoSensitiveOutput();
  });

  it("do not contain a callback URL or a token in it", async () => {
    await remember(
      await authRequest("/sign-up/email", {
        body: { email: EMAIL, password: PASSWORD, name: "Owner" },
        ip: nextIp(),
      }),
    );
    // Better Auth logs an untrusted callbackURL with the URL in the message.
    const res = await authRequest("/sign-in/email", {
      body: {
        email: EMAIL,
        password: PASSWORD,
        callbackURL: `https://evil.example/cb?session_token=${SYNTHETIC_TOKEN}&u=${EMAIL}`,
      },
      origin: BASE_URL,
      ip: nextIp(),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "INVALID_CALLBACK_URL" });

    const text = output();
    expect(hasLine({ component: "better-auth", msg: "Invalid callbackURL" })).toBe(true);
    expect(
      hasLine({
        component: "better-auth",
        msg: "API error 403",
        details: [{ code: "INVALID_CALLBACK_URL" }],
      }),
    ).toBe(true);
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
    await verifyCapturedEmail(EMAIL, { auth, ip: nextIp() });
    const signIn = await authRequest("/sign-in/email", {
      auth,
      ip: nextIp(),
      body: { email: EMAIL, password: PASSWORD },
    });
    expect(signIn.status).toBe(200);
    // Bootstrap failure leaves sign-in available for later repair.
    expect(res.status).toBe(200);
    expect(await db.user.count()).toBe(1);
    expect(await db.workspace.count()).toBe(0);

    const text = output();
    expect(
      hasLine({
        level: "error",
        event: "bootstrap_failed",
        code: "Error",
        msg: "Personal workspace bootstrap failed.",
      }),
    ).toBe(true);
    expect(text).not.toContain("bootstrap failed for");
    expectNoSensitiveOutput();
  });
});

/** A database client in which each method of one model fails with sensitive text in the error. */
function failingModelDb(model: "user" | "rateLimit"): PrismaClient {
  const fail = () => {
    const error = new Error(
      `query failed for ${EMAIL} with ${PASSWORD} ${SYNTHETIC_TOKEN} ${DB_ERROR_SECRET}`,
    );
    return Promise.reject(Object.assign(error, { code: DB_ERROR_SECRET }));
  };
  const failingModel = new Proxy({}, { get: () => fail });
  return new Proxy(db, {
    get(target, property, receiver) {
      return property === model ? failingModel : Reflect.get(target, property, receiver);
    },
  }) as PrismaClient;
}

describe("unexpected errors", () => {
  it.each([
    ["in an endpoint (user query)", "user"],
    ["in the rate limiter (rateLimit query)", "rateLimit"],
  ] as const)("%s give a generic 500 and a log entry without details", async (_label, model) => {
    const auth = createAuth(getAuthEnv(), failingModelDb(model));
    const res = await authRequest("/sign-in/email", {
      body: { email: EMAIL, password: PASSWORD },
      ip: nextIp(),
      auth,
    });
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({
      code: "INTERNAL_SERVER_ERROR",
      message: "Internal server error.",
    });

    const text = output();
    expect(
      hasLine({
        level: "error",
        component: "better-auth",
        msg: "Unexpected error",
        details: [{ name: "Error" }],
      }),
    ).toBe(true);
    expect(text).not.toContain("query failed");
    expectNoSensitiveOutput();
  });
});
