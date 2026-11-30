import "server-only";
import { z } from "zod";

/**
 * Server-only environment variables.
 *
 * Each group is validated lazily, when the feature that needs it initializes.
 * Thus `next build` does not need database or authentication secrets.
 * Error messages name the variables but never include their values.
 */

const postgresUrl = z.url({ protocol: /^postgres(ql)?$/, error: "must be a postgres:// URL" });

const databaseEnvSchema = z.object({
  DATABASE_URL: postgresUrl,
});

export type DatabaseEnv = z.infer<typeof databaseEnvSchema>;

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

const authEnvSchema = z.object({
  BETTER_AUTH_SECRET: z.string().min(32, "must be at least 32 characters"),
  BETTER_AUTH_URL: httpOrigin,
  SIGNUP_ALLOWED_EMAILS: z.string().optional(),
});

export type AuthEnv = z.infer<typeof authEnvSchema>;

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
  return parseGroup("database", databaseEnvSchema, source);
}

let databaseEnv: DatabaseEnv | undefined;

export function getDatabaseEnv(): DatabaseEnv {
  databaseEnv ??= parseDatabaseEnv(process.env);
  return databaseEnv;
}

export function parseAuthEnv(source: Record<string, string | undefined>): AuthEnv {
  return parseGroup("auth", authEnvSchema, source);
}

let authEnv: AuthEnv | undefined;

export function getAuthEnv(): AuthEnv {
  authEnv ??= parseAuthEnv(process.env);
  return authEnv;
}
