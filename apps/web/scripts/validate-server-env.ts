import { EnvValidationError, parseAuthEnv, parseDatabaseEnv } from "../src/lib/env/server.ts";

try {
  // Apply the same origin and proxy rules that the auth handler uses.
  parseAuthEnv(process.env);
  parseDatabaseEnv(process.env);
} catch (error) {
  // The schema reports variable names and rules only. Send the startup error to stderr.
  const message =
    error instanceof EnvValidationError ? error.message : "Server environment validation failed.";
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
