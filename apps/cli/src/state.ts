import { CliError } from "./error.ts";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join } from "node:path";
import { TerminalControlInput, TerminalStartInput } from "@devws/contracts/terminal";
import { inside } from "./git.ts";

export type Target = { server: string; workspace: string; project: string };
export type PendingMutation = { target: Target; input: TerminalStartInput | TerminalControlInput };
type TimerAction = PendingMutation["input"]["action"];

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxStateBytes = 8192;

export function parseOrigin(value: unknown, allowLoopback: boolean) {
  if (
    typeof value !== "string" ||
    value.length > 255 ||
    !/^https?:\/\/[^/\\?#@\s]+\/?$/.test(value) ||
    /[\p{Cc}\p{Cf}\p{Cs}]/u.test(value)
  ) {
    throw new CliError("Specify a server origin without credentials, a path, or a query.");
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CliError("Specify a valid server origin.");
  }
  if (
    url.protocol !== "https:" &&
    !(allowLoopback && url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname))
  ) {
    throw new CliError("The server origin must use HTTPS.");
  }

  return url.origin;
}

export function parseTarget(
  server: unknown,
  workspace: unknown,
  project: unknown,
  allowLoopback: boolean,
): Target {
  if (
    typeof workspace !== "string" ||
    !uuid.test(workspace) ||
    typeof project !== "string" ||
    !uuid.test(project)
  ) {
    throw new CliError("Specify explicit workspace and project UUIDs.");
  }
  return {
    server: parseOrigin(server, allowLoopback),
    workspace: workspace.toLowerCase(),
    project: project.toLowerCase(),
  };
}

function isMissing(error: unknown) {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

async function canonicalDestination(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (!isMissing(error) || dirname(path) === path) throw error;
    const parent = await canonicalDestination(dirname(path));
    return join(parent, basename(path));
  }
}

async function readJson(path: string): Promise<unknown> {
  try {
    if (!(await lstat(path)).isFile()) throw new Error();
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const bytes = Buffer.alloc(maxStateBytes + 1);
      const { bytesRead } = await file.read(bytes);
      if (bytesRead > maxStateBytes) throw new Error();
      return JSON.parse(bytes.toString("utf8", 0, bytesRead)) as unknown;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw new CliError("The local workspace state cannot be read safely.");
  }
}

async function writeJson(path: string, value: Target | PendingMutation) {
  const temp = join(dirname(path), `temp-${randomUUID()}`);
  const file = await open(temp, "wx", 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(value));
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temp, path);
  } catch {
    await unlink(temp).catch(() => undefined);
    throw new CliError("The local workspace state could not be saved.");
  }
}

function stateObject(value: unknown) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CliError("The local workspace state is invalid.");
  }
  return value;
}

function readTarget(value: unknown, allowLoopback: boolean) {
  const target = stateObject(value);
  if (
    !("server" in target && "workspace" in target && "project" in target) ||
    Object.keys(target).length !== 3
  ) {
    throw new CliError("The local workspace mapping is invalid.");
  }
  return parseTarget(target.server, target.workspace, target.project, allowLoopback);
}

export async function openWorkspaceState(
  root: string,
  env: NodeJS.ProcessEnv,
  allowLoopback: boolean,
) {
  const override = process.platform === "win32" ? env.LOCALAPPDATA : env.XDG_CONFIG_HOME;
  const defaultDir =
    process.platform === "win32"
      ? join(homedir(), "AppData", "Local")
      : process.platform === "darwin"
        ? join(homedir(), "Library", "Application Support")
        : join(homedir(), ".config");
  const directory = join(
    override && isAbsolute(override) ? override : defaultDir,
    "developer-workspace",
  );
  const destination = await canonicalDestination(directory);
  if (inside(destination, root))
    throw new CliError("Workspace state must be outside the Git worktree.");

  await mkdir(directory, { mode: 0o700, recursive: true });
  const stat = await lstat(directory);
  if (!stat.isDirectory() || (await realpath(directory)) !== destination) {
    throw new CliError("The local workspace state directory is invalid.");
  }
  if (
    process.platform !== "win32" &&
    (stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0)
  ) {
    throw new CliError(
      "The local workspace state directory must be owned and writable only by you.",
    );
  }

  const key = createHash("sha256").update(root).digest("hex");
  const mapPath = join(destination, `${key}.json`);
  const pendingPath = (action: TimerAction, requestKey: string) =>
    join(destination, `${key}-${action}-${requestKey}.json`);

  return {
    async readTarget() {
      const value = await readJson(mapPath);
      return value === undefined ? undefined : readTarget(value, allowLoopback);
    },
    saveTarget(target: Target) {
      return writeJson(mapPath, target);
    },
    async readPending(): Promise<PendingMutation | undefined> {
      for (const name of (await readdir(destination)).sort()) {
        if (!name.startsWith(`${key}-`) || !name.endsWith(".json")) continue;
        const match = /^(start|pause|resume|stop)-(.+)$/.exec(name.slice(key.length + 1, -5));
        if (!match) continue;
        const action = match[1] as TimerAction;
        const requestKey = match[2] ?? "";
        if (!uuid.test(requestKey)) continue;
        const value = await readJson(pendingPath(action, requestKey));
        if (value === undefined) continue;
        const pending = stateObject(value);
        if (!("target" in pending && "input" in pending) || Object.keys(pending).length !== 2) {
          throw new CliError("The saved timer request is invalid.");
        }
        const target = readTarget(pending.target, allowLoopback);
        const input =
          action === "start"
            ? TerminalStartInput.safeParse(pending.input)
            : TerminalControlInput.safeParse(pending.input);
        if (
          !input.success ||
          input.data.action !== action ||
          input.data.requestKey !== requestKey ||
          (input.data.action === "start" && input.data.projectId !== target.project)
        ) {
          throw new CliError("The saved timer request is invalid.");
        }
        return { target, input: input.data };
      }
    },
    savePending({ target, input }: PendingMutation) {
      return writeJson(pendingPath(input.action, input.requestKey), { target, input });
    },
    async clearPending({ input }: PendingMutation) {
      await unlink(pendingPath(input.action, input.requestKey)).catch((error: unknown) => {
        if (!isMissing(error)) throw new CliError("The saved timer request could not be cleared.");
      });
    },
  };
}
