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
