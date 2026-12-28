import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { ERROR_STATUS, passwordLength } from "@devws/contracts";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { verifyPassword } from "better-auth/crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { DEFAULT_MAX_BODY_BYTES, readBodyBytes } from "@/lib/api/mutation-body";
import { appendSignInAppearanceCookie } from "@/lib/security/appearance-cookie";
import { sessionCookieName } from "@/lib/security/session-cookie";
import { getDb } from "@/lib/db";
import { type AuthEnv, getAuthEnv, type TrustedProxy } from "@/lib/env/server";
import { getLogger, isRecord, reduceLogArg, safeErrorCode } from "@/lib/logger";
import { findAddressAccounts, lockAccount } from "@/modules/identity/account-lock";
import { authEmailPlugin } from "@/modules/identity/auth-email";
import { bootstrapInAuthHook, ensurePersonalWorkspace } from "@/modules/identity/bootstrap";
import {
  isSignupAllowed,
  parseSignupAllowlist,
  signupNotAllowedError,
} from "@/modules/identity/signup-allowlist";
import { sendAuthLink } from "@/modules/identity/verification-mail";

type AuthLogLevel = "debug" | "info" | "warn" | "error";

/**
 * The Better Auth log messages that are written as they are. Each one is fixed text without
 * request data. Source: the `logger.warn` and `logger.error` calls in Better Auth 1.7.31
 * (`better-auth/dist/api/**`, `better-auth/dist/utils/password.mjs`,
 * `better-auth/dist/utils/validate-user-info.mjs`).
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

function writeAuthLog(level: "warn" | "error", text: string, ...details: object[]): void {
  getLogger()[level](
    { component: "better-auth", ...(details.length > 0 ? { details } : {}) },
    text,
  );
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
 * The public methods of the enabled authentication routes.
 * `/get-session` also accepts POST in Better Auth, but Better Auth 1.7.31 rejects it with
 * 405 METHOD_NOT_ALLOWED_DEFER_SESSION_REQUIRED when `session.deferSessionRefresh` is off
 * (better-auth/dist/api/routes/session.mjs). Thus only GET is enabled.
 */
export const ENABLED_AUTH_ROUTES: Readonly<Record<string, readonly string[]>> = {
  "/sign-up/email": ["POST"],
  "/sign-in/email": ["POST"],
  "/sign-out": ["POST"],
  "/get-session": ["GET"],
  "/send-verification-email": ["POST"],
  "/verify-email": ["POST"],
  "/request-password-reset": ["POST"],
  "/reset-password": ["POST"],
};

export const ENABLED_AUTH_PATHS: readonly string[] = Object.keys(ENABLED_AUTH_ROUTES);

/**
 * All other HTTP endpoints of Better Auth 1.7.31 with this configuration (the router endpoint
 * map in `better-auth/dist/api/index.mjs`, `getEndpoints`). They return 404.
 * The reset link goes directly to the reset form. The token callback and error routes stay disabled.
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
  "/reset-password/:token",
  "/revoke-other-sessions",
  "/revoke-session",
  "/revoke-sessions",
  "/sign-in/social",
  "/unlink-account",
  "/update-session",
  "/update-user",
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
 * Vercel overwrites this header at its edge. That mode requires one address.
 * The self-hosted mode selects an address by counting from the right.
 */
const FORWARDED_FOR_HEADER = "x-forwarded-for";

/**
 * Copies the request with a server-selected client address. Returns null when a trusted
 * proxy is configured and the forwarding header fails validation.
 */
export function withTrustedClientIp(
  request: Request,
  trustedProxy: TrustedProxy,
  trustedProxyHops: number,
): Request | null {
  const address = trustedClientAddress(request.headers, trustedProxy, trustedProxyHops);
  if (address === null) return null;
  const headers = new Headers(request.headers);
  headers.delete(CLIENT_IP_HEADER);
  if (address) headers.set(CLIENT_IP_HEADER, address);
  // Build the copy from its parts. `new Request(request, init)` fails in `next start`: the route
  // gets a wrapped request, and undici cannot read its internal state.
  const init: RequestInit & { duplex?: "half" } = { method: request.method, headers };
  if (request.body !== null) {
    init.body = request.body;
    init.duplex = "half";
  }
  return new Request(request.url, init);
}

// A missing address is valid only in private mode. A null result rejects the request.
export function trustedClientAddress(
  headers: Headers,
  trustedProxy: TrustedProxy,
  trustedProxyHops: number,
): string | null | undefined {
  const hops = trustedProxy === "vercel" ? 1 : trustedProxyHops;
  if (hops > 0) {
    const addresses = headers
      .get(FORWARDED_FOR_HEADER)
      ?.split(",")
      .map((ip) => ip.replace(/^[ \t]+|[ \t]+$/g, ""));
    if (
      !addresses ||
      addresses.length < hops ||
      (trustedProxy === "vercel" && addresses.length !== 1) ||
      addresses.some((ip) => ip.includes("%") || isIP(ip) === 0)
    ) {
      return null;
    }
    return addresses[addresses.length - hops]!;
  }
  return undefined;
}

const CREDENTIAL_LIMITS = new Map([
  ["/sign-in/email", 5],
  ["/sign-up/email", 3],
]);
const MAIL_REQUEST_LIMITS = new Map([
  ["/send-verification-email", 3],
  ["/request-password-reset", 3],
]);
const ACTIVATION_ADDRESS_LIMIT = 3;
const MAIL_RESPONSE_FLOOR_MS = 500;
const PRIVATE_CREDENTIAL_CAP = 1_000;

export async function countAddressRequest(
  db: PrismaClient,
  secret: string,
  scope: string,
  identifier: string,
  max: number,
) {
  const digest = createHmac("sha256", secret).update(identifier.trim().toLowerCase()).digest("hex");
  const key = `private-credential|${scope}|${digest}`;
  const [counter] = await db.$queryRaw<{ count: number; retryAfter: number }[]>`
    INSERT INTO "RateLimit" (id, key, count, "lastRequest")
    VALUES (gen_random_uuid(), ${key}, 1, (extract(epoch FROM statement_timestamp()) * 1000)::bigint)
    ON CONFLICT (key) DO UPDATE SET
      count = CASE
        WHEN "RateLimit"."lastRequest" <= excluded."lastRequest" - 60000 THEN 1
        ELSE least("RateLimit".count + 1, ${max + 1})
      END,
      "lastRequest" = CASE
        WHEN "RateLimit".count >= ${max}
          AND "RateLimit"."lastRequest" > excluded."lastRequest" - 60000 THEN "RateLimit"."lastRequest"
        ELSE greatest("RateLimit"."lastRequest", excluded."lastRequest")
      END
    RETURNING count, greatest(1, ceil(
      ("lastRequest" + 60000 - extract(epoch FROM statement_timestamp()) * 1000) / 1000
    ))::integer AS "retryAfter"
  `;
  return counter;
}

async function limitCredentialAddress(
  db: PrismaClient,
  secret: string,
  path: string,
  email: string,
  max: number,
): Promise<void> {
  const counter = await countAddressRequest(db, secret, path, email, max);
  if (!counter || counter.count > max) {
    throw new APIError(
      "TOO_MANY_REQUESTS",
      { message: "Too many requests. Please try again later." },
      { "X-Retry-After": String(counter?.retryAfter ?? 60) },
    );
  }
}

type ScheduleMail = (task: () => Promise<void>) => void;
interface AuthRequestState {
  scheduleMail?: ScheduleMail;
  verifiedPassword?: string;
  signOutToken?: string;
  signInAppearance?: string;
}

/** Creates a Better Auth instance. Call `getAuth()` in application code. */
export function createAuth(env: AuthEnv, db: PrismaClient, readOnlySession?: true) {
  const privateAccess = env.AUTH_TRUSTED_PROXY === "none" && env.TRUSTED_PROXY_HOPS === 0;
  const allowlist = parseSignupAllowlist(env.SIGNUP_ALLOWED_EMAILS);
  const bootstrap = (userId: string) =>
    bootstrapInAuthHook(userId, (id) => ensurePersonalWorkspace(id, db));

  const requestState = new AsyncLocalStorage<AuthRequestState>();
  const prisma = prismaAdapter(db, { provider: "postgresql", transaction: true });

  async function allowActivationMail(email: string) {
    const counter = await countAddressRequest(
      db,
      env.BETTER_AUTH_SECRET,
      "activation",
      email,
      ACTIVATION_ADDRESS_LIMIT,
    );
    return counter !== undefined && counter.count <= ACTIVATION_ADDRESS_LIMIT;
  }

  function deliver(kind: "verify" | "reset", email: string, token: string) {
    const link = new URL(
      kind === "verify" ? "/verify-email" : "/reset-password",
      env.BETTER_AUTH_URL,
    );
    link.hash = new URLSearchParams({ token }).toString();

    const task = async () => {
      try {
        await sendAuthLink(email, kind, link.href);
      } catch (error) {
        writeAuthLog("warn", "Authentication email delivery failed", reduceLogArg(error));
      }
    };
    const schedule = requestState.getStore()?.scheduleMail;
    if (schedule) schedule(task);
    else return task();
  }

  const secure = env.BETTER_AUTH_URL.startsWith("https://");
  const auth = betterAuth({
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    trustedOrigins: [env.BETTER_AUTH_URL],
    database: (options: Parameters<typeof prisma>[0]): ReturnType<typeof prisma> => {
      const adapter = prisma(options);
      return {
        ...adapter,
        async findOne<T>(input: Parameters<typeof adapter.findOne>[0]) {
          const result = await adapter.findOne<T>(input);
          if (
            input.model === "session" &&
            input.join?.user &&
            (!isRecord(result) || !isRecord(result.user) || result.user.emailVerified !== true)
          ) {
            return null;
          }
          if (!result && input.model === "user" && input.join?.account) {
            const match = input.where.find((condition) => condition.field === "email");
            if (typeof match?.value === "string") {
              const accounts = await findAddressAccounts(db, match.value);
              if (accounts.length === 1) {
                return adapter.findOne<T>({
                  ...input,
                  where: input.where.map((condition) =>
                    condition === match ? { field: "id", value: accounts[0]!.id } : condition,
                  ),
                });
              }
            }
          }
          return result;
        },
        create(input) {
          if (input.model !== "session") return adapter.create(input);
          const { data } = input;
          if (!isRecord(data) || typeof data.userId !== "string")
            throw new APIError("UNAUTHORIZED");
          const userId = data.userId;
          const state = requestState.getStore();
          // Serialize session creation with address changes and password recovery.
          return db.$transaction(async (tx) => {
            const user = await lockAccount(tx, userId);
            const credential =
              state?.verifiedPassword &&
              (await tx.account.findFirst({
                where: {
                  userId,
                  accountId: userId,
                  providerId: "credential",
                  password: state.verifiedPassword,
                },
                select: { id: true },
              }));
            if (!user?.emailVerified || !credential) {
              throw new APIError("UNAUTHORIZED", { code: "INVALID_EMAIL_OR_PASSWORD" });
            }
            const preferences = await tx.userPreferences.findUnique({
              where: { userId },
              select: { appearance: true },
            });
            // The first sign-in can precede the creation of preferences.
            state.signInAppearance = preferences?.appearance ?? "SYSTEM";
            return prismaAdapter(tx, { provider: "postgresql" })(options).create(input);
          });
        },
      };
    },
    plugins: [authEmailPlugin(db, deliver, env.BETTER_AUTH_URL, allowActivationMail)],
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      minPasswordLength: passwordLength.min,
      maxPasswordLength: passwordLength.max,
      password: {
        async verify(input) {
          const valid = await verifyPassword(input);
          const state = requestState.getStore();
          if (valid && state) state.verifiedPassword = input.hash;
          return valid;
        },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7,
      updateAge: 60 * 60 * 24,
      // GET session checks in read-only mode must also skip expired-session deletion.
      ...(readOnlySession ? { deferSessionRefresh: true } : {}),
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 30,
      customRules: {
        ...Object.fromEntries(
          Array.from(CREDENTIAL_LIMITS, ([path, max]) => [
            path,
            { window: 60, max: privateAccess ? PRIVATE_CREDENTIAL_CAP : max },
          ]),
        ),
        ...Object.fromEntries(
          Array.from(MAIL_REQUEST_LIMITS, ([path, max]) => [
            path,
            { window: 60, max: privateAccess ? 30 : max },
          ]),
        ),
        "/reset-password": { window: 60, max: 5 },
      },
    },
    advanced: {
      // Supply the host prefix directly. Better Auth otherwise adds its secure prefix.
      useSecureCookies: false,
      defaultCookieAttributes: { secure, httpOnly: true, sameSite: "lax", path: "/" },
      cookies: { session_token: { name: sessionCookieName(env.BETTER_AUTH_URL) } },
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
        if (ctx.path === "/sign-out") {
          const state = requestState.getStore();
          if (state) {
            // Use the same signed cookie as Better Auth's sign-out endpoint.
            const token = await ctx.getSignedCookie(
              ctx.context.authCookies.sessionToken.name,
              ctx.context.secret,
            );
            if (token) state.signOutToken = token;
          }
          return;
        }
        const email: unknown = ctx.body?.email;
        if (typeof email !== "string" || ctx.path === "/send-verification-email") {
          return;
        }
        const registration = ctx.path === "/sign-up/email";
        if (registration && isSignupAllowed(email, allowlist)) {
          return;
        }
        const max =
          MAIL_REQUEST_LIMITS.get(ctx.path) ??
          (privateAccess ? CREDENTIAL_LIMITS.get(ctx.path) : undefined);
        if (max !== undefined) {
          await limitCredentialAddress(db, env.BETTER_AUTH_SECRET, ctx.path, email, max);
        }
        if (registration) {
          throw signupNotAllowedError();
        }
      }),
    },
    databaseHooks: {
      user: {
        create: {
          // Apply the allowlist to Better Auth user creation paths.
          before: async (user) => {
            if (!isSignupAllowed(user.email, allowlist)) {
              throw signupNotAllowedError();
            }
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
  const guardedHandler = async (
    request: Request,
    missingForwardedFor = false,
    scheduleMail?: ScheduleMail,
  ): Promise<Response> => {
    // Only enabled endpoints go to Better Auth (and thus to its database rate limiter).
    const rejected = rejectUnlistedAuthRequest(request);
    if (rejected) {
      return rejected;
    }
    const url = new URL(request.url);
    const path = url.pathname.slice(AUTH_BASE_PATH.length);
    const mailRequest = MAIL_REQUEST_LIMITS.has(path);
    const deadline = performance.now() + MAIL_RESPONSE_FLOOR_MS;
    const state: AuthRequestState = { scheduleMail };
    let response: Response;
    try {
      const trusted = withTrustedClientIp(request, env.AUTH_TRUSTED_PROXY, env.TRUSTED_PROXY_HOPS);
      if (trusted === null || (!privateAccess && missingForwardedFor)) {
        const badRequest = Response.json({ message: "Bad request." }, { status: 400 });
        await logAuthErrorResponse(badRequest);
        return badRequest;
      }
      if (mailRequest && trusted.headers.has("cookie")) {
        // Keep the cookie-based Origin check without passing the session cookie.
        trusted.headers.set("cookie", "devws-anonymous=1");
      }
      const bounded =
        request.method === "POST" && (trusted.body || trusted.headers.has("content-length"))
          ? new Request(trusted.url, {
              method: trusted.method,
              headers: trusted.headers,
              body: Buffer.from(await readBodyBytes(trusted, DEFAULT_MAX_BODY_BYTES)),
            })
          : trusted;
      response = await requestState.run(state, () => handler(bounded));
      appendSignInAppearanceCookie(response, env.BETTER_AUTH_URL, state.signInAppearance);
      // Better Auth catches deletion errors. Discard its cookie headers on failure
      // so the browser can retry with the same token. A read error also returns 500.
      if (response.ok && state.signOutToken) {
        const active = await db.session.count({
          where: { token: state.signOutToken, expiresAt: { gte: new Date() } },
        });
        if (active) response = internalServerError();
      }
      if ((mailRequest || path === "/sign-up/email") && response.ok) {
        let remaining = deadline - performance.now();
        while (remaining > 0) {
          await delay(Math.ceil(remaining));
          remaining = deadline - performance.now();
        }
      }
    } catch (error) {
      if (
        error instanceof ApiError &&
        (error.code === "PAYLOAD_TOO_LARGE" || error.code === "VALIDATION_ERROR")
      ) {
        response = Response.json(
          { code: error.code, message: error.message },
          { status: ERROR_STATUS[error.code] },
        );
        await logAuthErrorResponse(response);
        return response;
      }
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

// The global references also survive hot reload in development.
const globalForAuth = globalThis as typeof globalThis & { auth?: Auth; readOnlySessionAuth?: Auth };

/**
 * Returns the Better Auth instance. The instance is created on first use, so `next build`
 * does not need authentication or database variables.
 */
export function getAuth(): Auth {
  globalForAuth.auth ??= createAuth(getAuthEnv(), getDb());
  return globalForAuth.auth;
}

/** Internal GET session checks use the same auth configuration with writes deferred. */
export function getReadOnlySessionAuth(): Auth {
  globalForAuth.readOnlySessionAuth ??= createAuth(getAuthEnv(), getDb(), true);
  return globalForAuth.readOnlySessionAuth;
}
