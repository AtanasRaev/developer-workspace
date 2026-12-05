import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { CliError } from "./error.ts";
import type { Target } from "./state.ts";

export type CredentialPurpose = "timer" | "tasks";

export type CredentialStore = {
  save(target: Target, purpose: CredentialPurpose, token: string): Promise<void>;
  read(target: Target, purpose: CredentialPurpose): Promise<string>;
  remove(target: Target, purpose: CredentialPurpose): Promise<void>;
};

type StoreOptions = {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  spawnProcess?: typeof spawn;
  timeoutMs?: number;
  executable?: string;
};

const service = "developer-workspace-cli-v1";
const linuxOnly = "Saved credentials require Linux with Secret Service. Use the hidden prompt.";
const localBus = /^unix:(?:path=\/|abstract=)[A-Za-z0-9_./%-]+(?:,guid=[0-9a-f]{32})?$/i;
const maxOutputBytes = 100;

function attributes(target: Target, purpose: CredentialPurpose) {
  const key = createHash("sha256")
    .update(JSON.stringify([target.server, target.workspace, target.project, purpose]))
    .digest("hex");
  return ["service", service, "target", key];
}

export function createSecretToolStore(options: StoreOptions = {}): CredentialStore {
  const {
    env = process.env,
    platform = process.platform,
    executable = "/usr/bin/secret-tool",
    spawnProcess = spawn,
    timeoutMs = 10_000,
  } = options;
  const address = env.DBUS_SESSION_BUS_ADDRESS;
  if (platform !== "linux") throw new CliError(linuxOnly);
  if (!address || !localBus.test(address)) {
    throw new CliError("A local Secret Service session is required. Use the hidden prompt.");
  }

  function run(args: string[], input?: string) {
    return new Promise<string>((resolve, reject) => {
      const output = Buffer.alloc(maxOutputBytes);
      let length = 0;
      let settled = false;
      const child = spawnProcess(executable, args, {
        cwd: "/",
        env: {
          DBUS_SESSION_BUS_ADDRESS: address,
          LC_ALL: "C",
        },
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"],
        shell: false,
        timeout: timeoutMs,
        killSignal: "SIGKILL",
      });

      function fail() {
        if (settled) return;
        settled = true;
        output.fill(0);
        child.kill("SIGKILL");
        reject();
      }

      child.stdout?.on("data", (chunk: Buffer) => {
        if (!settled && chunk.length <= maxOutputBytes - length) {
          chunk.copy(output, length);
          length += chunk.length;
        } else {
          fail();
        }
        chunk.fill(0);
      });
      child.stdout?.once("error", fail);
      child.stdin?.once("error", fail);
      child.once("error", fail);
      child.once("close", (code) => {
        if (settled) return;
        if (code !== 0) {
          fail();
          return;
        }
        settled = true;
        const value = output.toString("utf8", 0, length);
        output.fill(0);
        resolve(value);
      });
      if (input !== undefined) child.stdin?.end(input);
    });
  }

  return {
    async save(target, purpose, token) {
      await run(
        ["store", "--label=Developer Workspace CLI", ...attributes(target, purpose)],
        token,
      ).catch(() => {
        throw new CliError(
          "Could not confirm credential storage. Check your keyring before retrying.",
        );
      });
    },
    async read(target, purpose) {
      return run(["lookup", ...attributes(target, purpose)]).catch(() => {
        throw new CliError(
          "No saved credential is accessible. Unlock the keyring or use the hidden prompt.",
        );
      });
    },
    async remove(target, purpose) {
      await run(["clear", ...attributes(target, purpose)]).catch(() => {
        throw new CliError(
          "Could not confirm credential removal. Check the keyring or revoke the token in the browser.",
        );
      });
    },
  };
}
