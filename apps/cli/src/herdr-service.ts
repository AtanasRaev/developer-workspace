import { execFileSync } from "node:child_process";
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  readlinkSync,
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
import { checkCoreEndpoint, CoreSocketError } from "./herdr-core-ipc.ts";
import { checkHerdrCredential } from "./herdr-delivery.ts";
import { lockHerdrEndpoint, lockHerdrHandle } from "./herdr-endpoint-lock.ts";
import { isHerdrEndpoint, isLocalPath } from "./herdr-ipc.ts";
import { bindingFor, SessionError, Sessions, sessionStatus } from "./herdr-sessions.ts";
import { HerdrLocalState } from "./herdr-local-state.ts";
import { requirePrivateDiagnostics } from "./private-diagnostics.ts";
import { parseOrigin } from "./state.ts";

const unit = "devws-herdr-core.service";
const reinstall = "Check Node and the CLI. Run workspace herdr service install again.";
const unsafe =
  "Refused an unsafe or unrecognized user unit. Check the unit file and its directory.";
class LoginUnavailable extends CliError {}
const login = "Unlock the keyring or run workspace herdr login --provider herdr-core.";
const busy = "A connector already uses this endpoint.";
const refused =
  "herdr-core uploads stopped for this run. Check the device enrollment and credential.";
const forbidden = "The server or a protection before it refused the request (HTTP 403).";
const local = "Check local files, free space, socket permissions and locks.";
const direct =
  "To stop and disable collection, run systemctl --user disable --now devws-herdr-core.service.";
const reasons = new Map([
  [1, reinstall],
  [203, reinstall],
  [64, "Check the service settings."],
  [65, "Check the herdr-core socket, generation and data."],
  [66, refused],
  [67, "This run lost its approval. Use a separate --state directory for each run."],
  [68, "Invalid saved credential. Run workspace herdr login --provider herdr-core."],
  [
    69,
    "Check the session journal and workspace herdr status. Check the limits or enroll a new device.",
  ],
  [75, login],
  [76, "Waiting for herdr-core."],
  [77, busy],
  [78, local],
  [79, forbidden],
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
  if (encode(settings) !== value) throw new CliError(unsafe);
  return settings;
}

function render(settings: Installation) {
  return `# Managed by workspace herdr service
# Format=1
[Unit]
Description=Devaxis herdr-core connector
StartLimitIntervalSec=0

[Service]
Type=exec
Environment=DEVWS_HERDR_SERVICE=${encode(settings)}
UnsetEnvironment=NODE_OPTIONS NODE_DEBUG NODE_DEBUG_NATIVE
ExecStart="${settings.node}" "${settings.cli}" herdr service
Restart=on-failure
RestartPreventExitStatus=1 64 65 66 67 68 69 203
RestartForceExitStatus=SIGHUP SIGPIPE SIGTERM SIGINT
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
      const contents = readFileSync(fd, "utf8");
      // The first release had no format line. Both formats use the same settings.
      if (!/^# Managed by workspace herdr service\n(?:# Format=1\n)?\[Unit\]\n/.test(contents))
        throw new Error();
      const settings = decode(/^Environment=DEVWS_HERDR_SERVICE=(.+)$/m.exec(contents)![1]!);
      return { contents, settings };
    } finally {
      closeSync(fd);
    }
  } catch {
    throw new CliError(unsafe);
  }
}

// Keep the refusal behind the fake. A missing test replacement must fail closed.
export const userManager = {
  run(args: string[]) {
    if (process.env.NODE_ENV === "test" || process.env.NODE_TEST_CONTEXT) throw new Error();
    return execFileSync("/usr/bin/systemctl", args, {
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
      timeout: 60_000,
    });
  },
};

function control(action: string) {
  try {
    const args = ["--user", action];
    if (action === "show")
      args.push(
        "--property=FragmentPath,DropInPaths,ActiveState,UnitFileState,ExecMainCode,ExecMainStatus,Result",
      );
    if (action !== "daemon-reload") args.push(unit);
    return userManager.run(args);
  } catch {
    const recovery =
      action === "daemon-reload"
        ? "Run systemctl --user daemon-reload. Check service status. Repeat install if necessary."
        : "Check the user manager with systemctl --user status devws-herdr-core.service. Repeat the command.";
    throw new CliError(`systemctl --user ${action} failed. ${recovery} ${direct}`);
  }
}

function inspect() {
  return new Map(
    control("show")
      .trim()
      .split("\n")
      .map((line) => {
        const i = line.indexOf("=");
        return [line.slice(0, i), line.slice(i + 1)];
      }),
  );
}

function stopped(info: Map<string, string>) {
  const active = info.get("ActiveState");
  return active === "inactive" || active === "failed";
}

function checkFragment(path: string, fragment: string) {
  if (!fragment || fragment === path) return;
  try {
    if (realpathSync(fragment) === realpathSync(path)) return;
  } catch {
    // A loaded file can already be missing from disk.
  }
  throw new CliError(
    `The manager loaded another unit file at ${fragment}. Use the same XDG_CONFIG_HOME as the user manager.`,
  );
}

// Global service policy applies to all units. Refuse overrides for this name or its prefixes.
function checkManager(path: string, replacing = false) {
  const props = inspect();
  const fragment = props.get("FragmentPath") || "";
  const overrides = props.get("DropInPaths") || "";
  if (!fragment && !(replacing && stopped(props)))
    throw new CliError(
      "The user manager did not load the unit file. Check XDG_CONFIG_HOME and run systemctl --user daemon-reload.",
    );
  checkFragment(path, fragment);
  if (
    overrides &&
    !overrides
      .split(" ")
      .every((file) => file.endsWith(".conf") && dirname(file).endsWith("/service.d"))
  )
    throw new CliError(
      "Refused an unsafe drop-in. Check the unit overrides with systemctl --user cat " + unit + ".",
    );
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

function state(info: Map<string, string>) {
  const active = info.get("ActiveState");
  if (active === "active" || active === "reloading") return "Running.";
  if (active === "deactivating") return "Stopping.";
  if (active === "inactive") return "Stopped.";
  const code = info.get("ExecMainCode");
  const result = info.get("Result");
  const reason =
    code === "2" ||
    code === "3" ||
    result === "signal" ||
    result === "core-dump" ||
    result === "oom-kill"
      ? "A signal stopped collection."
      : (reasons.get(Number(info.get("ExecMainStatus"))) ??
        "Service failed. Check the user manager.");
  return active === "activating"
    ? `Waiting, next attempt within one minute. ${reason}`
    : `Ended. ${reason}`;
}

function status(path: string, output: Output) {
  const info = inspect();
  const enabled = info.get("UnitFileState") === "enabled" ? "enabled" : "disabled";
  const current = state(info);
  try {
    checkFragment(path, info.get("FragmentPath") || "");
    const file = readUnit(path);
    if (!file) return output(`Not installed here. Unit ${enabled}. ${current} ${direct}`);
    const { settings } = file;
    output(
      `Installed, ${enabled}. ${current}${binariesAvailable(settings) ? "" : " " + reinstall}\nServer ${settings.server}\nDevice ${settings.deviceId}`,
    );
  } catch (error) {
    const reason = error instanceof CliError ? error.message : unsafe;
    output(`${current} Unit ${enabled}. Unit file ${path}. ${reason} ${direct}`);
  }
}

export async function collectionStatus(requested?: string) {
  const path = unitPath();
  checkParents(dirname(path));
  const settings = readUnit(path)?.settings;
  const directory = requested ?? settings?.directory;
  if (!directory) return "No installed service. Specify --state for a terminal run.";
  if (!lstatSync(directory, { throwIfNoEntry: false }))
    return "No recorded mode. Check the state directory.";
  const local = new HerdrLocalState(directory, Date.now, {}, "herdr-core", false);
  const recorded = sessionStatus(local);
  const last = "Last recorded mode. " + recorded;
  if (!settings || settings.directory !== directory) return last;
  requirePrivateDiagnostics();
  let expected;
  try {
    const saved = await readCoreLogin(settings, true, new AbortController().signal);
    if (!saved) return last;
    expected = checkHerdrCredential(settings.deviceId, saved).expected;
  } catch {
    return "Cannot verify the saved login. " + last;
  }
  if (!expected) return "Legacy mode. No local approval for durable sessions.";
  new Sessions(local, bindingFor(settings.server, settings.deviceId), "herdr-core", expected);
  const info = inspect();
  checkFragment(path, info.get("FragmentPath") ?? "");
  return info.get("ActiveState") === "active" ? recorded : last;
}

function unitPath() {
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(config, "systemd", "user", unit);
}

function checkParents(dir: string, depth = 0): string {
  if (depth > 40) throw new CliError("Configuration link loop. Correct the link.");
  let parent = "/";
  for (const part of dir.split("/")) {
    const path = join(parent, part);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) {
      if (depth) throw new CliError("Configuration link target is missing. Correct the link.");
      break;
    }
    if (stat.uid !== 0 && stat.uid !== process.geteuid!()) throw new CliError(unsafe);
    if (stat.isSymbolicLink()) {
      // Inspect each link before following it, including links inside a relative target.
      const target = readlinkSync(path);
      parent = checkParents(target.startsWith("/") ? target : parent + "/" + target, depth + 1);
      continue;
    }
    if (!stat.isDirectory() || (stat.mode & 0o022 && !(stat.uid === 0 && stat.mode & 0o1000)))
      throw new CliError(unsafe);
    parent = path;
  }
  return parent;
}

function withUnit(path: string, create: boolean, action: () => void) {
  if (!isLocalPath(path) || !process.geteuid?.() || process.platform !== "linux")
    throw new CliError(unsafe);
  const dir = dirname(path);
  checkParents(dir);
  if (create) mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!lstatSync(dir, { throwIfNoEntry: false }))
    throw new CliError("The user unit directory is missing. Run workspace herdr service install.");
  const fd = openSync(realpathSync(dir), constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    try {
      lockHerdrHandle(fd);
    } catch {
      throw new CliError("Cannot lock the user unit directory. Try again.");
    }
    action();
  } finally {
    closeSync(fd);
  }
}

function install(path: string, settings: Installation) {
  const previous = readUnit(path);
  if (previous) checkManager(path, true);
  const tmp = join(dirname(path), ".devws-" + crypto.randomUUID());
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, render(settings));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    stopUnit(path);
    // Check again under the directory lock, including on the first install.
    if (readUnit(path)?.contents !== previous?.contents) throw new CliError(unsafe);
    renameSync(tmp, path);
  } finally {
    if (lstatSync(tmp, { throwIfNoEntry: false })) unlinkSync(tmp);
  }
  control("daemon-reload");
  checkManager(path);
  control("enable");
  control("start");
}

const notInstalled = "The herdr-core user service is not installed.";

// A damaged or absent unit can make stop fail even when no process remains.
function stopUnit(path: string, disable = false) {
  let failure: CliError | undefined;
  try {
    control("stop");
  } catch (error) {
    failure = error as CliError;
  }
  if (!failure && !disable) return;
  let info;
  try {
    info = inspect();
  } catch (error) {
    failure ??= error as CliError;
  }
  let disableError;
  if (disable) {
    try {
      control("disable");
    } catch (error) {
      disableError = error as CliError;
    }
  }
  const fragment = info?.get("FragmentPath") || "";
  const inactive = info && stopped(info);
  const errors =
    (disableError && !(inactive && !fragment)) || (failure && !inactive)
      ? [failure?.message, disableError?.message].join(" ").trim()
      : "";
  let missing = false;
  try {
    if (inactive && (!fragment || disable)) {
      checkParents(dirname(path));
      missing = !lstatSync(path, { throwIfNoEntry: false });
    }
    if (disable) checkFragment(path, fragment);
  } catch (error) {
    const reason = error instanceof CliError ? error.message : "Check directory permissions.";
    const result =
      errors || (disable ? "Collection is stopped and disabled." : "Collection is stopped.");
    throw new CliError(`${result} ${reason}`);
  }
  if (errors) throw new CliError(missing ? `${notInstalled} ${errors}` : errors);
  if (missing) return notInstalled;
}

function remove(path: string, output: Output) {
  const message = stopUnit(path, true);
  if (message) return output(message);
  try {
    withUnit(path, false, () => {
      const file = readUnit(path);
      if (!file) throw new CliError("The unit file is missing.");
      unlinkSync(path);
      const { server, deviceId } = file.settings;
      output(
        `Removed the service. The keyring login and enrollment remain.\nTo remove the login, run workspace herdr logout --provider herdr-core --server ${server} --device ${deviceId}\nTo end enrollment, select Revoke device and Confirm revoke device on Herdr devices.`,
      );
    });
  } catch (error) {
    const reason = error instanceof CliError ? error.message : "Check directory permissions.";
    throw new CliError(
      `Collection is stopped and disabled. Did not delete ${unit}. ${reason} Inspect the file before you delete it manually. ${direct}`,
    );
  }
  control("daemon-reload");
}

export function manageService(action: string, output: Output) {
  const path = unitPath();
  try {
    if (action === "stop") {
      return output(
        stopUnit(path) ??
          "Stopped collection. If enabled, the service starts again at your next login.",
      );
    }
    if (action === "status") return status(path, output);
    if (action === "remove") return remove(path, output);
    if (action !== "start")
      throw new CliError("Use workspace herdr service install, start, stop, status or remove.");
    withUnit(path, false, () => {
      const file = readUnit(path);
      if (!file)
        throw new CliError(
          "The herdr-core user service is not installed. Run workspace herdr service install.",
        );
      if (!binariesAvailable(file.settings)) throw new CliError(reinstall);
      checkManager(path);
      control("start");
      output("Started the herdr-core user service.");
    });
  } catch (error) {
    const reason = error instanceof CliError ? error.message : "Check unit directory permissions.";
    throw new CliError(`Unit file ${path}. ${reason}`);
  }
}

export async function withRunSignals<T>(run: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  try {
    return await run(controller.signal);
  } finally {
    process.off("SIGTERM", stop);
    process.off("SIGINT", stop);
  }
}

// A stop during login must also discard a queue left by an earlier crash.
export async function readCoreLogin(settings: Settings, unattended: boolean, signal: AbortSignal) {
  const { directory, endpoint, server, deviceId } = settings;
  try {
    const credential = await createHerdrCredentialStore().read(
      { provider: "herdr-core", server, deviceId },
      signal,
      unattended,
    );
    if (!signal.aborted) return credential;
  } catch (error) {
    if (!signal.aborted) {
      if (unattended) throw new LoginUnavailable(login);
      throw error;
    }
  }

  // Another connector can own the endpoint or change the approval during the read.
  let release;
  try {
    release = lockHerdrEndpoint(endpoint);
    const state = new HerdrLocalState(directory, Date.now, {}, "herdr-core");
    const approval = state.approval();
    if (!approval || approval.endpoint === endpoint) state.stop(approval);
  } catch (error) {
    // A provider mismatch also means the directory belongs to another run.
    if (error instanceof CliError) return;
    if (!(error instanceof Error && error.message === "HERDR_CONNECTOR_ACTIVE")) throw error;
  } finally {
    release?.();
  }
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
    checkHerdrCredential(
      settings.deviceId,
      await createHerdrCredentialStore().read({ ...settings, provider: "herdr-core" }),
    );
  } catch {
    throw new CliError(login);
  }
  stderr.write(
    `Provider herdr-core on this machine\nServer ${settings.server}\nDevice ${settings.deviceId}\n\n${herdrConsent}\n\nThe connector starts now and at every login of this user. Installation replaces the entire managed unit, including your edits. Use workspace herdr service stop to stop collection.\nType yes to install or replace the service: `,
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
  const path = unitPath();
  try {
    withUnit(path, true, () => install(path, settings));
  } catch (error) {
    let current = "Cannot check collection. Run workspace herdr service status.";
    try {
      current = state(inspect());
    } catch {
      // The manager can be unavailable.
    }
    const reason =
      error instanceof CliError
        ? error.message
        : "Check free space and unit directory permissions.";
    throw new CliError(
      `Installation failed. ${current} Unit file ${path}. ${reason} Repeat install after you correct the problem.`,
    );
  }
  output("Installed, enabled and started the herdr-core user service.");
}

// Only the generated unit supplies this configuration. Leave foreground exit codes unchanged.
export async function runService(value: string, output: Output) {
  let settings: Installation;
  try {
    requirePrivateDiagnostics();
    settings = decode(value);
  } catch {
    return 64;
  }
  return withRunSignals((signal) => collectService(settings, output, signal));
}

async function collectService(settings: Installation, output: Output, signal: AbortSignal) {
  const { directory, endpoint, server, deviceId } = settings;
  let connector: HerdrConnector | undefined;
  let blocked = 0;
  const stop = () => {
    try {
      connector?.stop();
    } catch {
      // stop() records a local write failure in connector.health.
    }
  };
  try {
    const credential = await readCoreLogin(settings, true, signal);
    if (credential === undefined) return 0;
    try {
      checkHerdrCredential(deviceId, credential);
    } catch {
      return 68;
    }
    connector = new HerdrConnector(directory, {
      provider: "herdr-core",
      destination: { server, deviceId, credential },
      notice: output,
      onDeliveryBlocked(status) {
        blocked = status === 401 ? 66 : 79;
        output(reasons.get(blocked)!);
        stop();
      },
    });
    signal.addEventListener("abort", stop, { once: true });
    connector.approve({ endpoint, scope: "session" });
    if (!signal.aborted) await connector.start();
    await connector.finished();
    if (blocked) return blocked;
    if (connector.health === "error") return 78;
    output("herdr-core collection stopped.");
    return 0;
  } catch (error) {
    if (error instanceof Error && error.message === "HERDR_CONNECTOR_ACTIVE") {
      output(busy);
      return 77;
    }
    if (error instanceof SessionError) {
      output(error.message);
      return 69;
    }
    if (error instanceof LostApprovalError) {
      output(error.message);
      return 67;
    }
    if (error instanceof CoreReadError) {
      output(error.message);
      if (error.gap) return 76;
      return error instanceof CoreSocketError ? 78 : 65;
    }
    if (error instanceof LoginUnavailable) return 75;
    output(local);
    return 78;
  } finally {
    await connector?.close();
  }
}
