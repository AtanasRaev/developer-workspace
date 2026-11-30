import "server-only";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { createAuthMiddleware } from "better-auth/api";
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

/**
 * The Better Auth log messages that are written as they are. Each one is fixed text without
 * request data. Source: the `logger.warn` and `logger.error` calls in Better Auth 1.7.25 on the
 * paths that v0.0.3 uses (`better-auth/dist/api/**`, `better-auth/dist/utils/password.mjs`).
 */
const FIXED_LOG_MESSAGES: ReadonlySet<string> = new Set([
  "User not found",
  "Password not found",
  "Invalid password",
  "Password is too short",
  "Password is too long",
  "Failed to create user",
  "Failed to create session",
  "Failed to read session from database",
  "Failed to delete session from database",
  "Failed to run onExistingUserSignUp after sign-up",
  "Error pruning rate limit rows",
  "INTERNAL_SERVER_ERROR",
  "Blocked cross-site navigation login attempt (CSRF protection)",
  "onAPIError.onError threw",
  "validateUserInfo callback threw",
  "Rate limiting could not determine a client IP and is falling back to a single shared per-path bucket. Ensure your runtime forwards a trusted client IP header, then set `advanced.ipAddress.ipAddressHeaders` or `advanced.ipAddress.trustedProxies` so the address can be resolved.",
]);

/**
 * Better Auth messages that end with request data (`Invalid callbackURL: <value>`, see
 * `better-auth/dist/api/middlewares/origin-check.mjs`). Only the fixed start is written.
 */
const INVALID_URL_MESSAGE =
  /^Invalid (origin|callbackURL|redirectURL|errorCallbackURL|newUserCallbackURL)(?::|$)/;

/** The text for all other messages. */
export const UNLISTED_LOG_MESSAGE = "Unlisted log message";

/** Error class names, for example `PrismaClientKnownRequestError`. */
const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
/** Error codes: Better Auth codes, Prisma codes (`P2002`) and Node.js codes (`ECONNREFUSED`). */
const SAFE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Returns the message if it is fixed text. Otherwise it returns a fixed replacement. */
export function safeLogMessage(message: unknown): string {
  if (typeof message !== "string") {
    return UNLISTED_LOG_MESSAGE;
  }
  if (FIXED_LOG_MESSAGES.has(message)) {
    return message;
  }
  const invalidUrl = INVALID_URL_MESSAGE.exec(message);
  if (invalidUrl) {
    return `Invalid ${invalidUrl[1]}`;
  }
  return UNLISTED_LOG_MESSAGE;
}

/** Returns the code if it has the format of an error code (no request data). */
export function safeErrorCode(code: unknown): string | number | undefined {
  if (typeof code === "number") {
    return Number.isInteger(code) ? code : undefined;
  }
  return typeof code === "string" && SAFE_CODE.test(code) ? code : undefined;
}

/**
 * Keeps only the error class name and a safe error code of a log argument.
 * Never the message, the stack, the cause or other data.
 */
function reduceLogArg(arg: unknown): { name: string; code?: string | number } {
  if (!isRecord(arg)) {
    return { name: typeof arg };
  }
  const rawName = typeof arg.name === "string" ? arg.name : arg.constructor?.name;
  const name = typeof rawName === "string" && SAFE_NAME.test(rawName) ? rawName : "Object";
  const code =
    safeErrorCode(arg.code) ?? (isRecord(arg.body) ? safeErrorCode(arg.body.code) : undefined);
  return code === undefined ? { name } : { name, code };
}

function writeAuthLog(level: "warn" | "error", text: string, ...details: object[]): void {
  // v0.0.4 replaces console with the pino logger.
  if (level === "error") {
    console.error(`[better-auth] ${text}`, ...details);
  } else {
    console.warn(`[better-auth] ${text}`, ...details);
  }
}

/**
 * Log handler for Better Auth. It writes only warnings and errors. It writes only fixed messages
 * (`safeLogMessage`) and reduces each extra argument to `{ name, code }`. Thus request data
 * (URLs, emails, passwords, tokens, cookies) and error messages do not go into the logs.
 */
export function safeAuthLog(level: AuthLogLevel, message: unknown, ...args: unknown[]): void {
  if (level !== "warn" && level !== "error") {
    return;
  }
  writeAuthLog(level, safeLogMessage(message), ...args.map(reduceLogArg));
}

/**
 * Logs a response with an error status: the status number and, for a JSON body, the safe error
 * code. Client errors (4xx) are warnings. Server errors (5xx) are errors.
 */
export async function logAuthErrorResponse(response: Response): Promise<void> {
  if (response.status < 400) {
    return;
  }
  let code: string | number | undefined;
  if (response.headers.get("content-type")?.includes("application/json")) {
    try {
      const body: unknown = await response.clone().json();
      code = isRecord(body) ? safeErrorCode(body.code) : undefined;
    } catch {
      code = undefined;
    }
  }
  const level = response.status >= 500 ? "error" : "warn";
  writeAuthLog(level, `API error ${response.status}`, ...(code === undefined ? [] : [{ code }]));
}

/** The response for all server errors. It contains no error details. */
export function internalServerError(): Response {
  return Response.json(
    { code: "INTERNAL_SERVER_ERROR", message: "Internal server error." },
    { status: 500 },
  );
}

/** Base path of the Better Auth routes (Better Auth default, see the route `/api/auth/[...all]`). */
const AUTH_BASE_PATH = "/api/auth";

/**
 * The Better Auth HTTP endpoints that v0.0.3 uses, with their HTTP methods. The handler sends
 * only these requests to Better Auth. Each method is one of the `method` option of the endpoint.
 * `/get-session` also accepts POST in Better Auth, but Better Auth 1.7.25 rejects it with
 * 405 METHOD_NOT_ALLOWED_DEFER_SESSION_REQUIRED when `session.deferSessionRefresh` is off
 * (better-auth/dist/api/routes/session.mjs). Thus only GET is enabled.
 */
export const ENABLED_AUTH_ROUTES: Readonly<Record<string, readonly string[]>> = {
  "/sign-up/email": ["POST"],
  "/sign-in/email": ["POST"],
  "/sign-out": ["POST"],
  "/get-session": ["GET"],
};

export const ENABLED_AUTH_PATHS: readonly string[] = Object.keys(ENABLED_AUTH_ROUTES);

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

/**
 * Better Auth compares `disabledPaths` with the exact request path, so the list can contain only
 * static paths. `rejectUnlistedAuthRequest` stops all disabled paths before Better Auth runs.
 * `disabledPaths` is a second check in Better Auth.
 */
const STATIC_DISABLED_PATHS = DISABLED_AUTH_PATHS.filter(
  (path) => !path.split("/").some((part) => part.startsWith(":")),
);

/**
 * Returns a response for a request that is not for an enabled endpoint, or `null` for an enabled
 * endpoint. The path must be exactly an entry of ENABLED_AUTH_ROUTES (no trailing "/", no other
 * spelling). An unknown or disabled path gets 404. A wrong method on an enabled path gets 405.
 * These requests do not go to Better Auth, so they do not write a RateLimit row.
 */
export function rejectUnlistedAuthRequest(request: Request): Response | null {
  let pathname: string;
  try {
    pathname = new URL(request.url).pathname;
  } catch {
    return new Response("Not Found", { status: 404 });
  }
  const path = pathname.startsWith(`${AUTH_BASE_PATH}/`)
    ? pathname.slice(AUTH_BASE_PATH.length)
    : undefined;
  const methods =
    path !== undefined && Object.hasOwn(ENABLED_AUTH_ROUTES, path)
      ? ENABLED_AUTH_ROUTES[path]
      : undefined;
  if (methods === undefined) {
    return new Response("Not Found", { status: 404 });
  }
  if (!methods.includes(request.method)) {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { Allow: methods.join(", ") },
    });
  }
  return null;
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
  // Build the copy from its parts. `new Request(request, init)` fails in `next start`: the route
  // gets a wrapped request, and undici cannot read its internal state.
  const init: RequestInit & { duplex?: "half" } = { method: request.method, headers };
  if (request.body !== null) {
    init.body = request.body;
    init.duplex = "half";
  }
  return new Request(request.url, init);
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
    // A second check after rejectUnlistedAuthRequest (router `onRequest`, before the rate limiter).
    disabledPaths: [...STATIC_DISABLED_PATHS],
    telemetry: { enabled: false },
    logger: { level: "warn", log: safeAuthLog },
    // Better Auth throws errors that are not APIError out of the handler. The handler below logs
    // them with safeAuthLog. Without `throw`, better-call writes the full error to the console
    // (`# SERVER_ERROR`, better-call/dist/router.mjs). APIError still becomes a response.
    onAPIError: { throw: true },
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

  const handler = auth.handler;
  const guardedHandler = async (request: Request): Promise<Response> => {
    // Only enabled endpoints go to Better Auth (and thus to its database rate limiter).
    const rejected = rejectUnlistedAuthRequest(request);
    if (rejected) {
      return rejected;
    }
    let response: Response;
    try {
      response = await handler(withTrustedClientIp(request, env.AUTH_TRUSTED_PROXY));
    } catch (error) {
      // Unexpected errors (for example database errors). Only the class name and the code.
      writeAuthLog("error", "Unexpected error", reduceLogArg(error));
      return internalServerError();
    }
    await logAuthErrorResponse(response);
    return response.status >= 500 ? internalServerError() : response;
  };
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
