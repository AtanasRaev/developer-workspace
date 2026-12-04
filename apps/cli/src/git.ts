import { CliError } from "./error.ts";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access, lstat, realpath } from "node:fs/promises";
import { devNull } from "node:os";
import { delimiter, dirname, isAbsolute, join, relative, sep } from "node:path";
import { GitContext } from "@devws/contracts/terminal";

export function inside(path: string, directory: string) {
  const rest = relative(directory, path);
  return rest === "" || (!isAbsolute(rest) && rest !== ".." && !rest.startsWith(`..${sep}`));
}

async function worktreeMarkers(cwd: string) {
  const markers: string[] = [];
  for (let ancestor = cwd; ; ancestor = dirname(ancestor)) {
    if (await lstat(join(ancestor, ".git")).catch(() => undefined)) {
      markers.push(ancestor);
    }
    if (dirname(ancestor) === ancestor) break;
  }

  return markers;
}

async function gitExecutable(path: string, localDirectories: string[]) {
  for (const entry of path.split(delimiter)) {
    if (!isAbsolute(entry)) continue;
    const candidate = join(entry, process.platform === "win32" ? "git.exe" : "git");
    const executable = await realpath(candidate).catch(() => undefined);
    if (!executable) continue;
    if (
      localDirectories.some(
        (directory) => inside(candidate, directory) || inside(executable, directory),
      )
    ) {
      continue;
    }
    if (
      await access(executable, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return executable;
  }
  throw new CliError("Git was not found on a trusted executable path.");
}

export async function openGitWorktree(cwd: string, env: NodeJS.ProcessEnv) {
  const directory = await realpath(cwd);
  const markers = await worktreeMarkers(directory);
  const executable = await gitExecutable(env.PATH ?? env.Path ?? "", [directory, ...markers]);
  const gitEnv = {
    PATH: dirname(executable),
    SystemRoot: env.SystemRoot ?? env.SYSTEMROOT,
    WINDIR: env.WINDIR ?? env.windir,
    GIT_ALLOW_PROTOCOL: "",
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_TERMINAL_PROMPT: "0",
    LC_ALL: "C",
  };

  function git(args: string[]) {
    return new Promise<{ code: number; output: Buffer }>((resolve, reject) => {
      execFile(
        executable,
        [
          "--no-optional-locks",
          "-c",
          `core.hooksPath=${devNull}`,
          "-c",
          "core.fsmonitor=false",
          ...args,
        ],
        {
          cwd: directory,
          env: gitEnv,
          timeout: 5000,
          killSignal: "SIGKILL",
          maxBuffer: 16_384,
          encoding: "buffer",
          windowsHide: true,
        },
        (error, output) => {
          if (!error) resolve({ code: 0, output });
          else if (typeof error.code === "number" && !error.killed)
            resolve({ code: error.code, output });
          else reject(new CliError("Git did not finish safely."));
        },
      );
    });
  }

  function line(output: Buffer) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(output).replace(/\n$/, "");
    } catch {
      throw new CliError("Git did not return valid UTF-8 text.");
    }
  }

  const rootResult = await git(["rev-parse", "--show-toplevel"]);
  if (rootResult.code !== 0) throw new CliError("Run this command inside a Git worktree.");
  const rootPath = line(rootResult.output);
  if (!isAbsolute(rootPath)) throw new CliError("Git did not return an absolute worktree root.");
  const root = await realpath(rootPath);
  if (markers[0] !== root || !inside(directory, root))
    throw new CliError("Git did not return the current worktree root.");

  async function snapshot() {
    const head = await git(["symbolic-ref", "--quiet", "HEAD"]);
    if (head.code === 1) return GitContext.parse({ state: "detached" });
    if (head.code !== 0) throw new CliError("Git could not read HEAD.");

    const prefix = "refs/heads/";
    const ref = line(head.output);
    if (!ref.startsWith(prefix)) throw new CliError("HEAD does not point to a branch.");
    const branch = ref.slice(prefix.length);
    const validBranch = GitContext.safeParse({ state: "named", branch });
    if (!validBranch.success) throw new CliError("The current branch name cannot be sent safely.");

    const present = await git(["show-ref", "--verify", "--quiet", ref]);
    if (present.code !== 0 && present.code !== 1)
      throw new CliError("Git could not check the current branch.");
    return GitContext.parse({ state: present.code === 0 ? "named" : "unborn", branch });
  }

  return { root, snapshot };
}
