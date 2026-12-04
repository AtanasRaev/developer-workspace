#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";
import { debuglog } from "node:util";
import { TerminalStartInput, TerminalTokenSecret } from "@devws/contracts/terminal";
import { CliError } from "./error.ts";
import { openGitWorktree } from "./git.ts";
import { promptToken } from "./prompt.ts";
import { openWorkspaceState, parseTarget } from "./state.ts";
import type { PendingStart, Target } from "./state.ts";
import { readTimer, sendStart } from "./timer-api.ts";

const usage =
  "Use workspace setup --server <origin> --workspace <id> --project <id>, or workspace start.";

function parseSetup(args: readonly string[], allowLoopback: boolean) {
  const options = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    if (
      !key ||
      !["--server", "--workspace", "--project"].includes(key) ||
      !value ||
      options.has(key)
    ) {
      throw new CliError(usage);
    }
    options.set(key, value);
  }
  return parseTarget(
    options.get("--server"),
    options.get("--workspace"),
    options.get("--project"),
    allowLoopback,
  );
}

type Options = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  /** Tests can use an in-process server bound to a literal loopback address. */
  allowLoopback?: boolean;
  readToken?: () => Promise<string>;
  output?: (message: string) => void;
};

function requirePrivateDiagnostics() {
  // Node debug output can inspect request options, raw terminal input, and Git arguments.
  const debugCategories = ["http", "https", "net", "tls", "stream", "child_process"];
  const tlsDiagnostic = /^--(?:trace-tls|tls-keylog)(?:=|$)/;
  const nodeOptions = (process.env.NODE_OPTIONS ?? "").replaceAll(/["\\]/g, "").split(/\s+/);
  const tracesTls = [...process.execArgv, ...nodeOptions].some((option) =>
    tlsDiagnostic.test(option.replaceAll("_", "-")),
  );

  if (tracesTls || debugCategories.some((category) => debuglog(category).enabled)) {
    throw new CliError("Disable Node diagnostics before running workspace.");
  }
}

export async function runWorkspace(args: readonly string[], options: Options = {}) {
  const [command, ...rest] = args;
  const output = options.output ?? ((message: string) => process.stdout.write(`${message}\n`));
  if (command === "--help" && rest.length === 0) {
    output(usage);
    return;
  }
  if (command !== "setup" && !(command === "start" && rest.length === 0)) throw new CliError(usage);

  requirePrivateDiagnostics();
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const allowLoopback = options.allowLoopback === true;
  const setupTarget = command === "setup" ? parseSetup(rest, allowLoopback) : undefined;
  const git = await openGitWorktree(cwd, env);
  const state = await openWorkspaceState(git.root, env, allowLoopback);
  const pending = await state.readPending();

  async function getToken(target: Target) {
    output(`Server ${target.server}\nWorkspace ${target.workspace}\nProject ${target.project}`);
    const value = TerminalTokenSecret.safeParse(await (options.readToken ?? promptToken)());
    if (!value.success) throw new CliError("The project token format is invalid.");
    return value.data;
  }

  if (setupTarget) {
    if (pending) throw new CliError("Retry the saved timer start before you change the mapping.");
    await readTimer(setupTarget, await getToken(setupTarget));
    await state.saveTarget(setupTarget);
    output("Saved the worktree mapping.");
    return;
  }

  const mapped = pending?.target ?? (await state.readTarget());
  if (!mapped) throw new CliError("No project is mapped to this worktree. Run workspace setup.");

  if (pending) output("Retrying the saved start request with its original branch snapshot.");
  // A retry does not read the branch. It uses the branch in the original request.
  const context = pending?.input.gitContext ?? (await git.snapshot());
  if (context.state === "detached") output("Detached HEAD");
  else output(`${context.state === "unborn" ? "Unborn branch" : "Branch"} ${context.branch}`);
  const token = await getToken(mapped);

  let start: PendingStart;
  if (pending) {
    start = pending;
  } else {
    const current = await readTimer(mapped, token);
    if (current.state !== "idle") {
      throw new CliError(
        `A timer is ${current.state}. Stop it in the web app before starting another timer.`,
      );
    }
    start = {
      target: mapped,
      input: TerminalStartInput.parse({
        action: "start",
        projectId: mapped.project,
        revision: current.revision,
        requestKey: randomUUID(),
        gitContext: context,
      }),
    };
    await state.savePending(start);
  }

  const result = await sendStart(start, token).catch((error: unknown) => {
    const detail =
      error instanceof CliError ? error.message : "The timer server could not confirm the result.";
    throw new CliError(`${detail} Run workspace start to retry the saved request.`);
  });

  await state.clearPending(start.input.requestKey);
  if (result.rejected) throw result.rejected;
  output(
    result.data.startedRequest
      ? "Timer started."
      : `Start was already recorded. Current timer state is ${result.data.state}.`,
  );
}

function invokedDirectly(path: string | undefined) {
  if (!path) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(path)).href;
  } catch {
    return false;
  }
}

if (invokedDirectly(process.argv[1])) {
  try {
    await runWorkspace(process.argv.slice(2));
  } catch (error) {
    const message =
      error instanceof CliError ? error.message : "The workspace command could not finish safely.";
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
  }
}
