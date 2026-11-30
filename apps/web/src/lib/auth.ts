import "server-only";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { createAuthMiddleware, isAPIError } from "better-auth/api";
import type { PrismaClient } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import { type AuthEnv, getAuthEnv, type TrustedProxy } from "@/lib/env/server";
import { bootstrapInAuthHook, ensurePersonalWorkspace } from "@/modules/identity/bootstrap";
import {
  isSignupAllowed,
  parseSignupAllowlist,
  signupNotAllowedError,
} from "@/modules/identity/signup-allowlist";

type AuthLogLevel = "debug" | "info" | "warn" | "error";

const EMAIL_PATTERN = /[a-z0-9._%+-]+(?:@|%40)[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Keeps only the error name and code of a log argument. Never the message, the stack or data. */
function reduceLogArg(arg: unknown): { name: string; code?: string | number } {
  if (!isRecord(arg)) {
    return { name: typeof arg };
  }
  const name = typeof arg.name === "string" ? arg.name : (arg.constructor?.name ?? "Object");
  let code: string | number | undefined;
  if (typeof arg.code === "string" || typeof arg.code === "number") {
    code = arg.code;
  } else if (isRecord(arg.body) && typeof arg.body.code === "string") {
    code = arg.body.code;
  }
  return code === undefined ? { name } : { name, code };
}

/**
 * Log handler for Better Auth. It writes only warnings and errors. It removes email addresses
 * from the message and reduces each extra argument to `{ name, code }`.
 * Thus passwords, tokens, cookies, secrets and emails do not go into the logs.
 */
export function safeAuthLog(level: AuthLogLevel, message: string, ...args: unknown[]): void {
  if (level !== "warn" && level !== "error") {
    return;
  }
  const text = `[better-auth] ${String(message).replace(EMAIL_PATTERN, "[email]")}`;
  const reduced = args.map(reduceLogArg);
  // v0.0.4 replaces console with the pino logger.
  if (level === "error") {
    console.error(text, ...reduced);
  } else {
    console.warn(text, ...reduced);
  }
}

/**
 * Replaces the default API error logging of Better Auth. The default writes the error message
 * with the global Better Auth logger, which does not use `safeAuthLog`.
 * Client errors (4xx) are warnings. Server errors and unexpected errors are errors.
 */
export function logAuthApiError(error: unknown): void {
  if (isAPIError(error)) {
    if (error.status === "FOUND") {
      return;
    }
    const level = error.statusCode >= 500 ? "error" : "warn";
    safeAuthLog(level, `API error ${error.statusCode}: ${error.message}`, error);
    return;
  }
  safeAuthLog("error", "Unexpected error", error);
}

/** Base path of the Better Auth routes (Better Auth default, see the route `/api/auth/[...all]`). */
const AUTH_BASE_PATH = "/api/auth";

/** The Better Auth HTTP endpoints that v0.0.3 uses. */
export const ENABLED_AUTH_PATHS: readonly string[] = [
  "/sign-up/email",
  "/sign-in/email",
  "/sign-out",
  "/get-session",
];

/**
 * All other HTTP endpoints of Better Auth 1.7.25 with this configuration (the router endpoint
 * map in `better-auth/dist/api/index.mjs`, `getEndpoints`). They return 404.
 * `/ok` (health check) and `/error` (error page of the OAuth and password reset redirects)
 * are not needed: v0.0.3 has no OAuth and no password reset.
 * tests/unit/auth-endpoints.test.ts fails when a Better Auth upgrade adds an endpoint that is
 * in neither list.
 */
export const DISABLED_AUTH_PATHS: readonly string[] = [
  "/account-info",
  "/callback/:id",
  "/change-email",
  "/change-password",
  "/delete-user",
  "/delete-user/callback",
  "/error",
  "/get-access-token",
  "/link-social",
  "/list-accounts",
  "/list-sessions",
  "/ok",
  "/refresh-token",
  "/request-password-reset",
  "/reset-password",
  "/reset-password/:token",
  "/revoke-other-sessions",
  "/revoke-session",
  "/revoke-sessions",
  "/send-verification-email",
  "/sign-in/social",
  "/unlink-account",
  "/update-session",
  "/update-user",
  "/verify-email",
  "/verify-password",
];

const isParameterized = (path: string) => path.split("/").some((part) => part.startsWith(":"));

/**
 * Better Auth compares `disabledPaths` with the exact request path, so the list can contain
 * only static paths. Parameterized paths are matched with patterns (one segment per parameter).
 */
const STATIC_DISABLED_PATHS = DISABLED_AUTH_PATHS.filter((path) => !isParameterized(path));
const PARAMETERIZED_DISABLED_PATTERNS = DISABLED_AUTH_PATHS.filter(isParameterized).map(
  (path) =>
    new RegExp(
      `^${path
        .split("/")
        .map((part) => (part.startsWith(":") ? "[^/]+" : part))
        .join("/")}$`,
    ),
);

/**
 * Returns true when the request goes to a disabled parameterized endpoint. The path is
 * normalized as Better Auth does (`normalizePathname`): base path removed, trailing "/" removed.
 */
export function isDisabledParameterizedRequest(requestUrl: string): boolean {
  let pathname: string;
  try {
    pathname = new URL(requestUrl).pathname.replace(/\/+$/, "");
  } catch {
    return false;
  }
  if (!pathname.startsWith(`${AUTH_BASE_PATH}/`)) {
    return false;
  }
  const path = pathname.slice(AUTH_BASE_PATH.length);
  return PARAMETERIZED_DISABLED_PATTERNS.some((pattern) => pattern.test(path));
}

/**
 * The only header that Better Auth reads the client IP from (`advanced.ipAddress.ipAddressHeaders`).
 * Only this server sets it: `withTrustedClientIp` removes the value that a client sends.
 */
export const CLIENT_IP_HEADER = "x-devws-client-ip";

/**
 * The header with the client IP on Vercel. Vercel overwrites this header at its edge, so a
 * client cannot set it (https://vercel.com/docs/headers/request-headers). Better Auth accepts
 * only a single valid IP. Other values give no client IP (shared counter, see below).
 */
export const VERCEL_CLIENT_IP_HEADER = "x-forwarded-for";

/**
 * Returns a copy of the request in which `CLIENT_IP_HEADER` contains only a value from the trusted
 * proxy. With `none`, the header is removed. Better Auth then has no client IP. In production it
 * uses one shared counter per path ("no-trusted-ip"), in development and test "127.0.0.1".
 * Do not use `disableIpTracking`: with it and no IP, Better Auth skips the rate limit.
 */
export function withTrustedClientIp(request: Request, trustedProxy: TrustedProxy): Request {
  const headers = new Headers(request.headers);
  headers.delete(CLIENT_IP_HEADER);
  if (trustedProxy === "vercel") {
    const ip = request.headers.get(VERCEL_CLIENT_IP_HEADER);
    if (ip !== null) {
      headers.set(CLIENT_IP_HEADER, ip);
    }
  }
  return new Request(request, { headers });
}

/** Creates a Better Auth instance. Call `getAuth()` in application code. */
export function createAuth(env: AuthEnv, db: PrismaClient) {
  const allowlist = parseSignupAllowlist(env.SIGNUP_ALLOWED_EMAILS);
  const bootstrap = (userId: string) =>
    bootstrapInAuthHook(userId, (id) => ensurePersonalWorkspace(id, db));

  const auth = betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: [env.BETTER_AUTH_URL],
    database: prismaAdapter(db, { provider: "postgresql", transaction: true }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 15,
      maxPasswordLength: 128,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 30,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/sign-up/email": { window: 60, max: 3 },
      },
    },
    advanced: {
      database: { generateId: "uuid" },
      // Set explicitly: in the test environment Better Auth turns these checks off by default.
      disableOriginCheck: false,
      disableCSRFCheck: false,
      // The client IP for the rate limits comes only from CLIENT_IP_HEADER (see withTrustedClientIp).
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    // Checked in the router `onRequest` before the rate limiter: no handler and no RateLimit row.
    disabledPaths: [...STATIC_DISABLED_PATHS],
    telemetry: { enabled: false },
    logger: { level: "warn", log: safeAuthLog },
    onAPIError: { onError: logAuthApiError },
    hooks: {
      // Runs before the duplicate-email check of the endpoint, so a rejected email
      // gets the same response whether it exists or not (no account enumeration).
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== "/sign-up/email") {
          return;
        }
        const email: unknown = ctx.body?.email;
        if (typeof email === "string" && !isSignupAllowed(email, allowlist)) {
          throw signupNotAllowedError();
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          // The enforcement point for all user creation paths.
          before: async (user) => {
            if (!isSignupAllowed(user.email, allowlist)) {
              throw signupNotAllowedError();
            }
          },
          after: async (user) => {
            await bootstrap(user.id);
          },
        },
      },
      session: {
        create: {
          // Repairs a missing personal setup on each sign-in.
          after: async (session) => {
            await bootstrap(session.userId);
          },
        },
      },
    },
  });

  // Disabled parameterized endpoints get the same 404 as `disabledPaths`, before Better Auth
  // runs (thus also before the rate limiter).
  const handler = auth.handler;
  const guardedHandler = async (request: Request): Promise<Response> =>
    isDisabledParameterizedRequest(request.url)
      ? new Response("Not Found", { status: 404 })
      : handler(withTrustedClientIp(request, env.AUTH_TRUSTED_PROXY));
  return Object.assign(auth, { handler: guardedHandler, fetch: guardedHandler });
}

export type Auth = ReturnType<typeof createAuth>;

// One instance per server instance. The global reference also survives hot reload in development.
const globalForAuth = globalThis as typeof globalThis & { auth?: Auth };

/**
 * Returns the Better Auth instance. The instance is created on first use, so `next build`
 * does not need authentication or database variables.
 */
export function getAuth(): Auth {
  globalForAuth.auth ??= createAuth(getAuthEnv(), getDb());
  return globalForAuth.auth;
}
