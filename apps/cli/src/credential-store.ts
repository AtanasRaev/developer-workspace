import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import type { Provider } from "./agent-observation.ts";
import { CliError } from "./error.ts";
import type { Target } from "./state.ts";

export type CredentialPurpose = "timer" | "tasks";

export type CredentialStore = {
  save(target: Target, purpose: CredentialPurpose, token: string): Promise<void>;
  read(target: Target, purpose: CredentialPurpose): Promise<string>;
  remove(target: Target, purpose: CredentialPurpose): Promise<void>;
};

type DeviceTarget = { provider?: Provider; server: string; deviceId: string };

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

function attributes(identity: readonly string[]) {
  const key = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
  return ["service", service, "target", key];
}

function createLocalSecretStore(options: StoreOptions) {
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

  function run(args: string[], input?: string, signal?: AbortSignal, command = executable) {
    return new Promise<string>((resolve, reject) => {
      const output = Buffer.alloc(command === executable ? maxOutputBytes : 4096);
      let length = 0;
      let settled = false;
      const child = spawnProcess(command, args, {
        signal,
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
        if (!settled && chunk.length <= output.length - length) {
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
    async save(identity: string[], token: string) {
      await run(["store", "--label=Developer Workspace CLI", ...attributes(identity)], token).catch(
        () => {
          throw new CliError(
            "Could not confirm credential storage. Check your keyring before retrying.",
          );
        },
      );
    },
    async read(identity: string[], signal?: AbortSignal, unattended = false) {
      const key = attributes(identity);
      if (unattended) {
        // SearchItems returns unlocked and locked object paths. Do not start a keyring at boot.
        const result = await run(
          [
            "--user",
            "--auto-start=no",
            "--allow-interactive-authorization=no",
            "call",
            "org.freedesktop.secrets",
            "/org/freedesktop/secrets",
            "org.freedesktop.Secret.Service",
            "SearchItems",
            "a{ss}",
            "2",
            ...key,
          ],
          undefined,
          signal,
          "/usr/bin/busctl",
        );
        if (!/^aoao 1 "[/a-zA-Z0-9_]+" 0$/.test(result.trim()))
          throw new CliError("No unique unlocked login.");
      }
      return run(["lookup", ...key], undefined, signal).catch(() => {
        throw new CliError(
          identity[0] === "herdr-core"
            ? "No saved credential is accessible. Unlock the keyring or run workspace herdr login --provider herdr-core."
            : "No saved credential is accessible. Unlock the keyring or use the hidden prompt.",
        );
      });
    },
    async remove(identity: string[]) {
      await run(["clear", ...attributes(identity)]).catch(() => {
        throw new CliError(
          "Could not confirm credential removal. Check the keyring or revoke the token in the browser.",
        );
      });
    },
  };
}

export function createSecretToolStore(options: StoreOptions = {}): CredentialStore {
  const store = createLocalSecretStore(options);
  return {
    save: ({ server, workspace, project }, purpose, token) =>
      store.save([server, workspace, project, purpose], token),
    read: ({ server, workspace, project }, purpose) =>
      store.read([server, workspace, project, purpose]),
    remove: ({ server, workspace, project }, purpose) =>
      store.remove([server, workspace, project, purpose]),
  };
}

export function createHerdrCredentialStore(options: StoreOptions = {}) {
  const store = createLocalSecretStore(options);
  return {
    save: ({ provider = "herdr", server, deviceId }: DeviceTarget, token: string) =>
      store.save([provider, server, deviceId], token),
    read: (
      { provider = "herdr", server, deviceId }: DeviceTarget,
      signal?: AbortSignal,
      unattended?: boolean,
    ) => store.read([provider, server, deviceId], signal, unattended),
    remove: ({ provider = "herdr", server, deviceId }: DeviceTarget) =>
      store.remove([provider, server, deviceId]),
  };
}
