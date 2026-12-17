import "server-only";
import { z } from "zod";
import { validateMailEnv } from "./mail.ts";
import { productionDatabaseUrl } from "./production.ts";

/**
 * Server-only environment variables.
 *
 * Each group is validated lazily, when the feature that needs it initializes.
 * Thus `next build` does not need database or authentication secrets.
 * The Compose startup check uses the same parsers before it starts Next.js.
 * Error messages name the variables but never include their values.
 */

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/, error: "must be a postgres:// URL" });

const databaseEnvSchema = z.object({
  DATABASE_URL: postgresUrl,
});

export type DatabaseEnv = z.infer<typeof databaseEnvSchema>;
const deployment = z.literal("production").optional();
const databaseEnvSourceSchema = databaseEnvSchema
  .extend({
    DEVWS_DEPLOYMENT: deployment,
    DIRECT_URL: z.string().optional(),
    PRODUCTION_DB_ENDPOINT: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    if (env.DEVWS_DEPLOYMENT !== "production") return;
    if (!productionDatabaseUrl(env.DATABASE_URL, "runtime", env.PRODUCTION_DB_ENDPOINT)) {
      ctx.addIssue({
        code: "custom",
        path: ["DATABASE_URL"],
        message:
          "must use the pooled Neon production runtime role, PRODUCTION_DB_ENDPOINT and verify-full TLS",
      });
    }
    if (env.DIRECT_URL) {
      ctx.addIssue({
        code: "custom",
        path: ["DIRECT_URL"],
        message: "must be unset in the production app",
      });
    }
  })
  .transform(({ DATABASE_URL }): DatabaseEnv => ({ DATABASE_URL }));

/**
 * An http(s) URL that is an origin only: no credentials, no path other than "/",
 * no query and no hash. The parsed value is the origin, without a trailing "/".
 */
const httpOrigin = z
  .string()
  .superRefine((value, ctx) => {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "must be an http:// or https:// URL" });
      return;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      ctx.addIssue({ code: "custom", message: "must be an http:// or https:// URL" });
      return;
    }
    if (url.username !== "" || url.password !== "") {
      ctx.addIssue({ code: "custom", message: "must not contain credentials" });
    }
    if (url.pathname !== "/" || url.search !== "" || url.hash !== "" || /[?#]/.test(value)) {
      ctx.addIssue({ code: "custom", message: "must be an origin only (no path, query or hash)" });
    }
  })
  .transform((value) => new URL(value).origin);

/**
 * The proxy in front of the app that sets the client IP header for the rate limits.
 * - `none` (default): use the self-hosted hop count, which defaults to zero.
 * - `vercel`: the Vercel edge network. The app uses the `x-forwarded-for` header that Vercel sets.
 *   Set this value only on Vercel. On other hosts a client can send any value in this header.
 */
export const TRUSTED_PROXIES = ["none", "vercel"] as const;
export type TrustedProxy = (typeof TRUSTED_PROXIES)[number];

const trustedProxy = z
  .union([z.literal(""), z.enum(TRUSTED_PROXIES)], {
    error: `must be one of: ${TRUSTED_PROXIES.join(", ")}`,
  })
  .optional()
  .transform((value): TrustedProxy => (value === undefined || value === "" ? "none" : value));

const trustedProxyHops = z
  .string()
  .default("0")
  .refine((value) => {
    const hops = Number(value);
    return Number.isSafeInteger(hops) && hops >= 0 && String(hops) === value;
  }, "must be a non-negative safe integer in decimal notation")
  .transform(Number);

const authEnvSchema = z.object({
  BETTER_AUTH_SECRET: z.string().min(32, "must be at least 32 characters"),
  BETTER_AUTH_URL: httpOrigin,
  SIGNUP_ALLOWED_EMAILS: z.string().optional(),
  AUTH_TRUSTED_PROXY: trustedProxy,
  TRUSTED_PROXY_HOPS: trustedProxyHops,
});

export type AuthEnv = z.infer<typeof authEnvSchema>;

/** Accepts only an unset or empty variable. */
const unset = (message: string) =>
  z
    .string()
    .optional()
    .refine((value) => value === undefined || value === "", message);

/**
 * Better Auth also reads these variables from `process.env`, even when the auth
 * config sets the corresponding option. They can bypass the checks above, so
 * startup fails when they are set.
 */
const authBypassSchema = z.object({
  // Appended to trustedOrigins (better-auth dist/context/helpers.mjs).
  BETTER_AUTH_TRUSTED_ORIGINS: unset("must not be set; use BETTER_AUTH_URL"),
  // Replaces `secret` and skips the length check (better-auth dist/context/create-context.mjs).
  BETTER_AUTH_SECRETS: unset("must not be set; use BETTER_AUTH_SECRET"),
  // Turns telemetry on even when the config sets `telemetry.enabled: false`
  // (@better-auth/telemetry dist/node.mjs). Same truthy rule as Better Auth.
  BETTER_AUTH_TELEMETRY: z
    .string()
    .optional()
    .refine(
      (value) => !value || value === "0" || value.toLowerCase() === "false",
      "must not enable telemetry",
    ),
  // Destination of telemetry uploads (@better-auth/telemetry dist/node.mjs).
  BETTER_AUTH_TELEMETRY_ENDPOINT: unset("must not be set; telemetry is disabled"),
});

const authEnvSourceSchema = authEnvSchema
  .extend({
    ...authBypassSchema.shape,
    DEVWS_DEPLOYMENT: deployment,
    ALLOW_OPEN_REGISTRATION: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    const production = env.DEVWS_DEPLOYMENT === "production";
    if (
      env.ALLOW_OPEN_REGISTRATION !== undefined &&
      (production || env.ALLOW_OPEN_REGISTRATION !== "")
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["ALLOW_OPEN_REGISTRATION"],
        message: "must be unset while registration uses an allowlist",
      });
    }
    if (!production) return;
    const emails = (env.SIGNUP_ALLOWED_EMAILS ?? "")
      .split(",")
      .map((email) => email.trim())
      .filter(Boolean);
    if (emails.length === 0 || !emails.every((email) => z.email().safeParse(email).success)) {
      ctx.addIssue({
        code: "custom",
        path: ["SIGNUP_ALLOWED_EMAILS"],
        message: "must be a non-empty list of valid email addresses in production",
      });
    }
    if (env.AUTH_TRUSTED_PROXY !== "vercel") {
      ctx.addIssue({
        code: "custom",
        path: ["AUTH_TRUSTED_PROXY"],
        message: "must be vercel in production",
      });
    }
    if (!env.BETTER_AUTH_URL.startsWith("https://")) {
      ctx.addIssue({
        code: "custom",
        path: ["BETTER_AUTH_URL"],
        message: "must use HTTPS in production",
      });
    }
  })
  .refine((env) => env.AUTH_TRUSTED_PROXY !== "vercel" || env.TRUSTED_PROXY_HOPS === 0, {
    path: ["TRUSTED_PROXY_HOPS"],
    message: "must be 0 when AUTH_TRUSTED_PROXY is vercel",
  })
  .transform((env): AuthEnv => ({
    BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: env.BETTER_AUTH_URL,
    SIGNUP_ALLOWED_EMAILS: env.SIGNUP_ALLOWED_EMAILS,
    AUTH_TRUSTED_PROXY: env.AUTH_TRUSTED_PROXY,
    TRUSTED_PROXY_HOPS: env.TRUSTED_PROXY_HOPS,
  }));

export class EnvValidationError extends Error {
  constructor(group: string, issues: z.core.$ZodIssue[]) {
    const details = issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    super(`Invalid ${group} environment variables: ${details}`);
    this.name = "EnvValidationError";
  }
}

function parseGroup<T extends z.ZodType>(
  group: string,
  schema: T,
  source: Record<string, string | undefined>,
): z.infer<T> {
  const result = schema.safeParse(source);
  if (!result.success) {
    throw new EnvValidationError(group, result.error.issues);
  }
  return result.data;
}

export function parseDatabaseEnv(source: Record<string, string | undefined>): DatabaseEnv {
  return parseGroup("database", databaseEnvSourceSchema, source);
}

let databaseEnv: DatabaseEnv | undefined;

export function getDatabaseEnv(): DatabaseEnv {
  databaseEnv ??= parseDatabaseEnv(process.env);
  return databaseEnv;
}

export function parseAuthEnv(source: Record<string, string | undefined>): AuthEnv {
  const env = parseGroup("auth", authEnvSourceSchema, source);
  validateMailEnv(source);
  return env;
}

let authEnv: AuthEnv | undefined;

export function getAuthEnv(): AuthEnv {
  authEnv ??= parseAuthEnv(process.env);
  return authEnv;
}
