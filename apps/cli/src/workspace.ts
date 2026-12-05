#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { realpathSync } from "node:fs";
import { debuglog } from "node:util";
import {
  TaskReadTokenSecret,
  TerminalStartInput,
  TerminalTokenSecret,
} from "@devws/contracts/terminal";
import { createSecretToolStore } from "./credential-store.ts";
import type { CredentialPurpose, CredentialStore } from "./credential-store.ts";
import { CliError } from "./error.ts";
import { openGitWorktree } from "./git.ts";
import { promptToken } from "./prompt.ts";
import { openWorkspaceState, parseTarget } from "./state.ts";
import type { PendingMutation, Target } from "./state.ts";
import { checkTaskToken, parseTasks, readTasks } from "./tasks.ts";
import { readTimer, sendMutation } from "./timer-api.ts";

const usage =
  "Use workspace setup --server <origin> --workspace <id> --project <id>, workspace login --kind <timer|timer-control|tasks>, or workspace logout --kind <timer|tasks>. Add --saved at the end of a start, status, pause, resume, stop, tasks [--cursor <cursor>], or tasks show <task-id> command to use a saved credential.";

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
  credentialStore?: CredentialStore;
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
  const [command, ...commandArgs] = args;
  const output = options.output ?? ((message: string) => process.stdout.write(`${message}\n`));
  if (command === "--help" && commandArgs.length === 0) {
    output(usage);
    return;
  }
  const timerCommand =
    command === "start" ||
    command === "status" ||
    command === "pause" ||
    command === "resume" ||
    command === "stop";
  const useSaved = (timerCommand || command === "tasks") && commandArgs.at(-1) === "--saved";
  const rest = useSaved ? commandArgs.slice(0, -1) : commandArgs;
  if (command === "login" || command === "logout") {
    if (
      rest.length !== 2 ||
      rest[0] !== "--kind" ||
      !(
        rest[1] === "timer" ||
        rest[1] === "tasks" ||
        (command === "login" && rest[1] === "timer-control")
      )
    ) {
      throw new CliError(usage);
    }
  } else if (command !== "setup" && command !== "tasks" && !(timerCommand && rest.length === 0)) {
    throw new CliError(usage);
  }

  requirePrivateDiagnostics();
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const allowLoopback = options.allowLoopback === true;
  const setupTarget = command === "setup" ? parseSetup(rest, allowLoopback) : undefined;
  const git = await openGitWorktree(cwd, env);
  const state = await openWorkspaceState(git.root, env, allowLoopback);

  function showTarget(target: Target) {
    output(`Server ${target.server}\nWorkspace ${target.workspace}\nProject ${target.project}`);
  }

  function store() {
    return options.credentialStore ?? createSecretToolStore({ env });
  }

  async function getToken(target: Target, purpose: CredentialPurpose = "timer") {
    showTarget(target);
    const schema = purpose === "tasks" ? TaskReadTokenSecret : TerminalTokenSecret;
    const token = useSaved
      ? await store().read(target, purpose)
      : await (options.readToken ?? promptToken)();
    const value = schema.safeParse(token);
    if (!value.success) {
      if (useSaved) throw new CliError("The saved credential is invalid. Run workspace login.");
      throw new CliError(
        purpose === "tasks" ? "Use a task read token." : "The project token format is invalid.",
      );
    }
    return value.data;
  }

  if (command === "login" || command === "logout") {
    const target = await state.readTarget();
    if (!target) throw new CliError("No project is mapped to this worktree. Run workspace setup.");
    const credentialStore = store();
    const purpose = rest[1] === "tasks" ? "tasks" : "timer";
    if (command === "logout") {
      showTarget(target);
      await credentialStore.remove(target, purpose);
      output(
        `Removed the saved ${purpose === "tasks" ? "task read" : "timer"} credential from the accessible keyring. Revoke the token in the browser to prevent further use.`,
      );
      return;
    }
    const control = rest[1] === "timer-control";
    const permission =
      purpose === "tasks" ? "task read" : control ? "timer control" : "timer read and start";
    output(`Save or replace the ${permission} credential for this target.`);
    const token = await getToken(target, purpose);
    if (purpose === "tasks") {
      await checkTaskToken(target, token);
    } else {
      const current = await readTimer(target, token);
      if (current.control !== control) {
        throw new CliError(`The server did not confirm ${permission} permission for this token.`);
      }
    }
    await credentialStore.save(target, purpose, token);
    output("Saved the credential in your keyring.");
    return;
  }

  if (command === "tasks") {
    const tasks = parseTasks(rest);
    const target = await state.readTarget();
    if (!target) throw new CliError("No project is mapped to this worktree. Run workspace setup.");
    await readTasks(target, await getToken(target, "tasks"), tasks, output, useSaved);
    return;
  }

  const pending = await state.readPending();
  if (command === "setup" && setupTarget) {
    if (pending)
      throw new CliError(
        `Retry the saved timer ${pending.input.action} before you change the mapping.`,
      );
    await readTimer(setupTarget, await getToken(setupTarget));
    await state.saveTarget(setupTarget);
    output("Saved the worktree mapping.");
    return;
  }

  if (command === "setup") throw new CliError(usage);
  const mapped = pending?.target ?? (await state.readTarget());
  if (!mapped) throw new CliError("No project is mapped to this worktree. Run workspace setup.");

  if (command === "status") {
    const current = await readTimer(mapped, await getToken(mapped));
    if (current.state === "idle") output("No unfinished timer.");
    else if (current.projectMatches === true) output(`The mapped timer is ${current.state}.`);
    else if (current.projectMatches === false) output("Another project has an unfinished timer.");
    else output("There is an unfinished timer. The server did not confirm its project.");
    if (pending) output(`A saved ${pending.input.action} request is pending.`);
    return;
  }

  if (pending && pending.input.action !== command) {
    throw new CliError(`Run workspace ${pending.input.action} to retry the saved request first.`);
  }
  if (pending) output(`Retrying the saved ${pending.input.action} request.`);
  // Only a new start reads the branch. A retry uses its saved snapshot.
  const context =
    pending?.input.action === "start"
      ? pending.input.gitContext
      : command === "start"
        ? await git.snapshot()
        : undefined;
  if (context?.state === "detached") output("Detached HEAD");
  else if (context)
    output(`${context.state === "unborn" ? "Unborn branch" : "Branch"} ${context.branch}`);
  const token = await getToken(mapped);

  let mutation: PendingMutation;
  if (pending) {
    mutation = pending;
  } else {
    const current = await readTimer(mapped, token);
    const transition = { revision: current.revision, requestKey: randomUUID() };
    if (command === "start") {
      if (current.state !== "idle") {
        if (current.projectMatches === false) {
          throw new CliError(
            "Another project has an unfinished timer. Stop it before starting a timer.",
          );
        }
        if (current.projectMatches === true) {
          throw new CliError(
            `The mapped timer is ${current.state}. Stop it before starting a timer.`,
          );
        }
        throw new CliError("There is an unfinished timer. The server did not confirm its project.");
      }
      mutation = {
        target: mapped,
        input: TerminalStartInput.parse({
          action: "start",
          projectId: mapped.project,
          ...transition,
          gitContext: context,
        }),
      };
    } else {
      if (current.projectMatches === undefined || current.control === undefined) {
        throw new CliError("This server does not confirm terminal timer control support.");
      }
      if (!current.control) throw new CliError("Use a timer control token for this action.");
      if (current.state === "idle") throw new CliError("There is no unfinished timer.");
      if (!current.projectMatches) throw new CliError("Another project has an unfinished timer.");
      if (command === "pause" && current.state !== "running") {
        throw new CliError("The mapped timer is already paused.");
      }
      if (command === "resume" && current.state !== "paused") {
        throw new CliError("The mapped timer is already running.");
      }

      mutation = {
        target: mapped,
        input:
          command === "stop"
            ? { action: command, ...transition, billable: false }
            : { action: command, ...transition },
      };
    }
    if (await state.readPending()) {
      throw new CliError("Another timer request is pending. Run workspace status.");
    }
    await state.savePending(mutation);
  }

  const action = mutation.input.action;
  if (action === "stop") output("Stop saves worked time as non-billable.");
  const result = await sendMutation(mutation, token).catch((error: unknown) => {
    const detail =
      error instanceof CliError ? error.message : "The timer server could not confirm the result.";
    throw new CliError(
      `${detail} Run workspace ${action}${useSaved ? " --saved" : ""} to retry the saved request.`,
    );
  });

  await state.clearPending(mutation);
  if (result.rejected) throw result.rejected;
  if (
    result.data.replayed === true ||
    ("startedRequest" in result.data && result.data.startedRequest === false)
  ) {
    output(`The ${action} request was already recorded. No new action was taken.`);
  } else if (pending && result.data.replayed === undefined) {
    output("The original start request is confirmed.");
  } else {
    output(
      {
        start: "Timer started.",
        pause: "Timer paused.",
        resume: "Timer resumed.",
        stop: "Timer stopped.",
      }[action],
    );
  }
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
