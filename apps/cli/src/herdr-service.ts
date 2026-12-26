import { execFileSync } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { herdrConsent } from "@devws/contracts/herdr-consent";
import { HerdrId } from "@devws/contracts/herdr-values";
import { createHerdrCredentialStore } from "./credential-store.ts";
import { CliError } from "./error.ts";
import { HerdrConnector, LostApprovalError } from "./herdr-connector.ts";
import { CoreReadError } from "./herdr-core-contract.ts";
import { checkCoreEndpoint } from "./herdr-core-ipc.ts";
import { checkHerdrCredential } from "./herdr-delivery.ts";
import { lockHerdrHandle } from "./herdr-endpoint-lock.ts";
import { isHerdrEndpoint, isLocalPath } from "./herdr-ipc.ts";
import { HerdrLocalState } from "./herdr-local-state.ts";
import { requirePrivateDiagnostics } from "./private-diagnostics.ts";
import { parseOrigin } from "./state.ts";

const unit = "devws-herdr-core.service";
const reinstall = "Check Node and the CLI. Run workspace herdr service install again.";
const unsafe =
  "Refused an unsafe or unrecognized user unit. Check the unit file and its directory.";
const login = "Unlock the keyring or run workspace herdr login --provider herdr-core.";
const busy = "A connector already uses this endpoint.";
const refused =
  "herdr-core uploads stopped for this run. Check the device enrollment and credential.";
const reasons = new Map([
  [0, "Stopped."],
  [1, reinstall],
  [203, reinstall],
  [64, "Check the service settings, socket permissions and state directory."],
  [65, "Check the herdr-core socket, generation and data."],
  [66, refused],
  [67, "This run lost its approval. Use a separate --state directory for each run."],
  [68, "Invalid saved credential. Run workspace herdr login --provider herdr-core."],
  [75, login],
  [76, "Waiting for herdr-core."],
  [77, busy],
]);

type Settings = { server: string; deviceId: string; directory: string; endpoint: string };
type Installation = Settings & { node: string; cli: string };
type Output = (message: string) => void;

function validate({ node, cli, server, deviceId, directory, endpoint }: Installation) {
  if (
    !process.geteuid?.() ||
    process.platform !== "linux" ||
    ![node, cli].every((path) => isLocalPath(path) && !/["'$%\\;]/.test(path)) ||
    !isLocalPath(directory) ||
    !isHerdrEndpoint(endpoint) ||
    !HerdrId.safeParse(deviceId).success ||
    parseOrigin(server, false) !== server
  )
    throw new CliError("Check the service paths, server and device. Use a Linux user account.");
}

// Keep the socket and state paths out of the command line and systemd's variable expansion.
function encode({ node, cli, server, deviceId, directory, endpoint }: Installation) {
  return Buffer.from(JSON.stringify([node, cli, server, deviceId, directory, endpoint])).toString(
    "base64url",
  );
}

function decode(value: string) {
  const [node, cli, server, deviceId, directory, endpoint] = JSON.parse(
    Buffer.from(value, "base64url").toString("utf8"),
  ) as [string, string, string, string, string, string];
  const settings = { node, cli, server, deviceId, directory, endpoint };
  validate(settings);
  return settings;
}

function render(settings: Installation) {
  return `# Managed by workspace herdr service
[Unit]
Description=Devaxis herdr-core connector

[Service]
Type=exec
Environment=DEVWS_HERDR_SERVICE=${encode(settings)}
UnsetEnvironment=NODE_OPTIONS NODE_DEBUG NODE_DEBUG_NATIVE
ExecStart="${settings.node}" "${settings.cli}" herdr service
Restart=no
RestartForceExitStatus=75 76 77
RestartSec=60s
NoNewPrivileges=yes
UMask=0077
LimitCORE=0
StandardOutput=journal
StandardError=null

[Install]
WantedBy=default.target
`;
}

function readUnit(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })) return;
  try {
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.uid !== process.geteuid!() ||
        (stat.mode & 0o7777) !== 0o600 ||
        stat.size > 32768
      )
        throw new Error();
      const contents = readFileSync(fd);
      const settings = decode(
        /^Environment=DEVWS_HERDR_SERVICE=(.+)$/m.exec(contents.toString())![1]!,
      );
      if (!contents.equals(Buffer.from(render(settings)))) throw new Error();
      return settings;
    } finally {
      closeSync(fd);
    }
  } catch {
    throw new CliError(unsafe);
  }
}

function unchanged(path: string, previous: Installation) {
  if (JSON.stringify(readUnit(path)) !== JSON.stringify(previous)) throw new CliError(unsafe);
}

function publish(path: string, previous: Installation | undefined, settings: Installation) {
  const tmp = join(dirname(path), ".devws-" + crypto.randomUUID());
  const fd = openSync(tmp, "wx", 0o600);
  try {
    writeFileSync(fd, render(settings));
    fsyncSync(fd);
    if (previous) {
      unchanged(path, previous);
      renameSync(tmp, path);
    } else linkSync(tmp, path);
  } finally {
    closeSync(fd);
    if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
  }
}

function control(action: string) {
  try {
    const args = ["--user", action];
    if (action === "show")
      args.push(
        "--property=FragmentPath,DropInPaths,ActiveState,UnitFileState,ExecMainStatus,Result",
      );
    if (action !== "daemon-reload") args.push(unit);
    return execFileSync("/usr/bin/systemctl", args, {
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
      timeout: 60_000,
    });
  } catch {
    const recovery =
      action === "daemon-reload"
        ? "Run systemctl --user daemon-reload. Check service status. Repeat install if necessary."
        : "Check the user manager. Repeat the command or run workspace herdr service remove.";
    throw new CliError(`systemctl --user ${action} failed. ${recovery}`);
  }
}

function inspect(path: string) {
  const props = new Map(
    control("show")
      .trim()
      .split("\n")
      .map((line) => {
        const i = line.indexOf("=");
        return [line.slice(0, i), line.slice(i + 1)];
      }),
  );
  if (props.get("FragmentPath") !== path || props.get("DropInPaths")) throw new CliError(unsafe);
  return props;
}

function binariesAvailable(settings: Installation) {
  try {
    accessSync(settings.node, constants.X_OK);
    accessSync(settings.cli, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

function manage(path: string, action: string, output: Output, settings?: Installation) {
  const previous = readUnit(path);
  if (settings) {
    if (previous) {
      inspect(path);
      control("stop");
    }
    publish(path, previous, settings);
    control("daemon-reload");
    inspect(path);
    control("enable");
    control("start");
    output("Installed, enabled and started the herdr-core user service.");
    return;
  }
  if (!previous) {
    if (action === "status") return output("Not installed.");
    throw new CliError("The herdr-core user service is not installed.");
  }
  const info = inspect(path);
  if (action === "status") {
    const enabled = info.get("UnitFileState") === "enabled" ? "enabled" : "disabled";
    const reason =
      info.get("ActiveState") === "active"
        ? "Running."
        : info.get("Result") === "signal"
          ? "A signal stopped collection."
          : (reasons.get(Number(info.get("ExecMainStatus"))) ??
            "Service failed. Check the user manager.");
    output(
      `Installed, ${enabled}. ${binariesAvailable(previous) ? reason : reinstall}\nServer ${previous.server}\nDevice ${previous.deviceId}`,
    );
  } else if (action === "start") {
    if (!binariesAvailable(previous)) throw new CliError(reinstall);
    control("start");
    output("Started the herdr-core user service.");
  } else {
    control("stop");
    if (action === "stop") {
      output(
        info.get("UnitFileState") === "enabled"
          ? "Stopped collection. The service starts again at your next login."
          : "Stopped collection. The service is disabled.",
      );
      return;
    }
    control("disable");
    unchanged(path, previous);
    unlinkSync(path);
    control("daemon-reload");
    output(
      `Removed the service. The keyring login and enrollment remain.\nTo remove the login, run workspace herdr logout --provider herdr-core --server ${previous.server} --device ${previous.deviceId}\nTo end enrollment, select Revoke device and Confirm revoke device on Herdr devices.`,
    );
  }
}

function withUnit(action: string, output: Output, settings?: Installation) {
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  if (!isLocalPath(config) || !process.geteuid?.() || process.platform !== "linux")
    throw new CliError(unsafe);
  const dir = join(config, "systemd", "user");
  for (let parent = dir; parent !== "/"; parent = dirname(parent)) {
    const stat = lstatSync(parent, { throwIfNoEntry: false });
    if (
      stat &&
      (!stat.isDirectory() ||
        (stat.uid !== 0 && stat.uid !== process.geteuid!()) ||
        (stat.mode & 0o022 && !(stat.uid === 0 && stat.mode & 0o1000)))
    )
      throw new CliError(unsafe);
  }
  if (settings) mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir, { throwIfNoEntry: false })) return manage(join(dir, unit), action, output);
  const fd = openSync(dir, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    try {
      lockHerdrHandle(fd);
    } catch {
      throw new CliError("Cannot lock the user unit directory. Try again.");
    }
    manage(join(dir, unit), action, output, settings);
  } finally {
    closeSync(fd);
  }
}

export function manageService(action: string, output: Output) {
  if (!["status", "start", "stop", "remove"].includes(action))
    throw new CliError("Use workspace herdr service install, start, stop, status or remove.");
  withUnit(action, output);
}

async function savedLogin(settings: Settings) {
  return createHerdrCredentialStore().read({
    server: settings.server,
    deviceId: settings.deviceId,
    provider: "herdr-core",
  });
}

export async function installService(
  options: Settings,
  output: Output,
  io: { input: Readable; stderr: Writable },
) {
  const { input, stderr } = io;
  if (!(input as NodeJS.ReadStream).isTTY || !(stderr as NodeJS.WriteStream).isTTY)
    throw new CliError("Use an interactive terminal to install the service.");
  const settings = {
    ...options,
    node: process.execPath,
    cli: fileURLToPath(new URL("./workspace.ts", import.meta.url)),
  };
  validate(settings);
  checkCoreEndpoint(settings.endpoint);
  try {
    checkHerdrCredential(settings.deviceId, await savedLogin(settings));
  } catch {
    throw new CliError(login);
  }
  stderr.write(
    `Provider herdr-core on this machine\nServer ${settings.server}\nDevice ${settings.deviceId}\n\n${herdrConsent}\n\nThe connector starts now and at every login of this user. Use workspace herdr service stop to stop collection.\nType yes to install or replace the service: `,
  );
  const lines = createInterface({ input, terminal: false });
  try {
    const answer = await lines[Symbol.asyncIterator]().next();
    if (answer.value !== "yes") throw new CliError("Service installation cancelled.");
  } finally {
    lines.close();
  }
  try {
    new HerdrLocalState(settings.directory, Date.now, {}, "herdr-core").approval();
  } catch {
    throw new CliError("Check the private --state directory and its herdr-core approval.");
  }
  withUnit("install", output, settings);
}

// Only the generated unit supplies this configuration. Leave foreground exit codes unchanged.
export async function runService(value: string, output: Output) {
  let connector: HerdrConnector | undefined;
  let blocked = false;
  const stop = () => {
    try {
      connector?.stop();
    } catch {
      // stop() records a local write failure in connector.health.
    }
  };
  try {
    requirePrivateDiagnostics();
    const settings = decode(value);
    const { directory, endpoint, server, deviceId } = settings;
    let credential: string;
    try {
      credential = await savedLogin(settings);
    } catch {
      return 75;
    }
    try {
      checkHerdrCredential(deviceId, credential);
    } catch {
      return 68;
    }
    connector = new HerdrConnector(directory, {
      provider: "herdr-core",
      destination: { server, deviceId, credential },
      notice: output,
      onDeliveryBlocked() {
        blocked = true;
        output(refused);
        stop();
      },
    });
    connector.approve({ endpoint, scope: "session" });
    await connector.start();
    process.on("SIGTERM", stop);
    process.on("SIGINT", stop);
    await connector.finished();
    if (blocked) return 66;
    if (connector.health === "error") return 64;
    output("herdr-core collection stopped.");
    return 0;
  } catch (error) {
    if (error instanceof Error && error.message === "HERDR_CONNECTOR_ACTIVE") {
      output(busy);
      return 77;
    }
    if (error instanceof LostApprovalError) {
      output(error.message);
      return 67;
    }
    if (error instanceof CoreReadError) {
      output(error.message);
      return error.gap ? 76 : 65;
    }
    output("Herdr collection ended with an error.");
    return 64;
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
    await connector?.close();
  }
}
