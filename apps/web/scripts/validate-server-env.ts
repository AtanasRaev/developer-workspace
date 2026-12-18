import { MailEnvValidationError, validateMailEnv } from "../src/lib/env/mail.ts";
import { BillingEnvValidationError, parseBillingEnv } from "../src/lib/env/billing.ts";
import { EnvValidationError, parseAuthEnv, parseDatabaseEnv } from "../src/lib/env/server.ts";

try {
  // Apply the same origin and proxy rules that the auth handler uses.
  const auth = parseAuthEnv(process.env);
  parseDatabaseEnv(process.env);
  validateMailEnv(process.env);
  parseBillingEnv(process.env);
  if (auth.AUTH_TRUSTED_PROXY !== "vercel" && auth.TRUSTED_PROXY_HOPS === 0) {
    process.stderr.write(
      "Warning: TRUSTED_PROXY_HOPS=0 is for private single-user access only. " +
        "For shared access, use a fixed trusted proxy path and set the matching hop count.\n",
    );
  }
} catch (error) {
  // The schema reports variable names and rules only. Send the startup error to stderr.
  const message =
    error instanceof EnvValidationError ||
    error instanceof MailEnvValidationError ||
    error instanceof BillingEnvValidationError
      ? error.message
      : "Server environment validation failed.";
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
