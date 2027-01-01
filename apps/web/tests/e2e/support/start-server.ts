/**
 * Starts the E2E server: `next build`, then `next start`. Playwright runs this file with Node.js
 * (type stripping, no imports outside `node:`).
 *
 * Playwright gives the web server process its own environment merged with `webServer.env`. Thus
 * each variable of the shell (for example a development `DATABASE_URL` or `BETTER_AUTH_SECRET`)
 * would also go to Next.js. This launcher does not pass the parent environment. The child
 * processes get only:
 *
 * - the system variables in `PASSTHROUGH_KEYS`, and
 * - the values of `serverEnv()` (`tests/e2e/support/env.ts`), which Playwright sends as JSON in
 *   `DEVWS_E2E_SERVER_ENV`.
 *
 * The output of `next start` goes to the file in `DEVWS_E2E_SERVER_LOG`. The launcher does not
 * print it. The E2E tests read the file and make sure that it contains no credentials.
 */
import { spawn } from "node:child_process";
import { mkdirSync, openSync, rmdirSync } from "node:fs";

/**
 * System and network variables that the child processes need (the font download of `next build`
 * can need a proxy). They are not application settings.
 */
export const PASSTHROUGH_KEYS = [
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "NEXT_FONT_GOOGLE_MOCKED_RESPONSES",
] as const;

export const SERVER_ENV_KEY = "DEVWS_E2E_SERVER_ENV";
export const SERVER_LOG_KEY = "DEVWS_E2E_SERVER_LOG";

/**
 * The environment of `next build` and `next start`: the system variables from the parent and the
 * E2E values. No other variable of the parent goes to the child.
 */
export function childEnv(
  parent: Readonly<Record<string, string | undefined>>,
): Record<string, string> {
  const raw = parent[SERVER_ENV_KEY];
  if (!raw) throw new Error(`E2E: ${SERVER_ENV_KEY} is not set.`);
  const serverValues = JSON.parse(raw) as unknown;
  if (typeof serverValues !== "object" || serverValues === null || Array.isArray(serverValues)) {
    throw new Error(`E2E: ${SERVER_ENV_KEY} is not a JSON object.`);
  }
  const env: Record<string, string> = {};
  for (const key of PASSTHROUGH_KEYS) {
    const value = parent[key];
    if (value !== undefined) env[key] = value;
  }
  for (const [key, value] of Object.entries(serverValues)) {
    if (typeof value !== "string") throw new Error(`E2E: the value of ${key} is not a string.`);
    env[key] = value;
  }
  if (!env.DATABASE_URL || env.DATABASE_URL !== env.DIRECT_URL) {
    throw new Error("E2E: DATABASE_URL and DIRECT_URL must be the same test database URL.");
  }
  return env;
}

type Exit = { code: number | null; signal: NodeJS.Signals | null };

function run(args: string[], env: Record<string, string>, stdio: "inherit" | number) {
  return new Promise<Exit>((resolve, reject) => {
    const child = spawn("pnpm", ["exec", "next", ...args], {
      // Next.js sets NODE_ENV itself. The type of ProcessEnv requires it.
      env: env as NodeJS.ProcessEnv,
      stdio: ["ignore", stdio, stdio],
    });
    child.on("error", reject);
    child.on("exit", (code: number | null, signal: NodeJS.Signals | null) =>
      resolve({ code, signal }),
    );
  });
}

function exitCode({ code, signal }: Exit): number {
  return code ?? (signal ? 1 : 0);
}

/**
 * The message when `next start` stops with an error, for example `EADDRINUSE` when another
 * process uses the port. It gives only the path of the output file, not the content.
 */
export function startFailureMessage(code: number, logFile: string): string {
  return (
    `E2E: next start stopped with exit code ${code}. Its output is in ${logFile}. ` +
    'Refer to docs/testing.md, "The E2E server does not start".'
  );
}

class WorktreeInUseError extends Error {}

// Next.js writes .next and next-env.d.ts in the worktree. Keep the lock until the server stops.
export function lockWorktree(directory: string) {
  try {
    mkdirSync(directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    throw new WorktreeInUseError(
      "E2E: This worktree is in use. Use a separate worktree for each run.",
    );
  }
  return () => rmdirSync(directory);
}

async function main(port: string): Promise<void> {
  const env = childEnv(process.env);
  const logFile = process.env[SERVER_LOG_KEY];
  if (!logFile) throw new Error(`E2E: ${SERVER_LOG_KEY} is not set.`);
  const release = lockWorktree(".next-e2e-lock");
  process.once("exit", release);
  process.once("SIGTERM", () => process.exit(0));
  const build = await run(["build"], env, "inherit");
  if (exitCode(build) !== 0) process.exit(exitCode(build));
  const log = openSync(logFile, "a", 0o600);
  const start = await run(["start", "--port", port], env, log);
  // A stop by a signal is the normal end of the run (Playwright stops the server).
  if (start.code !== null && start.code !== 0) {
    console.error(startFailureMessage(start.code, logFile));
  }
  process.exit(exitCode(start));
}

if (import.meta.main) {
  const port = process.argv[2];
  if (!port || !/^\d+$/.test(port)) throw new Error("E2E: usage: start-server.ts <port>");
  main(port).catch((error: unknown) => {
    if (error instanceof WorktreeInUseError) {
      console.error(error.message);
      process.exit(1);
    }
    // Only the class name: a message could contain a value.
    console.error(`E2E: the server did not start (${(error as Error)?.name ?? "Error"}).`);
    process.exit(1);
  });
}
