import { isAbsolute } from "node:path";
import { addAbortSignal, type Readable, type Writable } from "node:stream";
import { herdrConsent } from "@devws/contracts/herdr-consent";
import { HerdrId, HerdrProvider } from "@devws/contracts/herdr-values";
import { createHerdrCredentialStore } from "./credential-store.ts";
import { CliError, ProtocolOutputAbandonedError } from "./error.ts";
import { bindingFor, Sessions, SessionWriteError } from "./herdr-sessions.ts";
import { HerdrLocalState } from "./herdr-local-state.ts";
import { HerdrConnector, LostApprovalError } from "./herdr-connector.ts";
import { coreEndpoint, runHerdrCoreCheck } from "./herdr-core-check.ts";
import { checkHerdrCredential } from "./herdr-delivery.ts";
import { mapUsage, runMapCommand } from "./herdr-map-command.ts";
import { readHerdrHooks } from "./herdr-hooks.ts";
import {
  collectionStatus,
  installService,
  manageService,
  readCoreLogin,
  runService,
  withRunSignals,
} from "./herdr-service.ts";
import { runHerdrMcp } from "./herdr-mcp.ts";
import { requirePrivateDiagnostics } from "./private-diagnostics.ts";
import { promptToken } from "./prompt.ts";
import { parseOrigin } from "./state.ts";

const usage = `Use workspace herdr with one of these commands.
  workspace herdr status [--state <directory>]
  workspace herdr login --durable --state <directory> [--provider herdr-core] --server <https-origin> --device <id>
  workspace herdr login|logout [--provider herdr-core] --server <https-origin> --device <id>
  workspace herdr run --server <https-origin> --device <id> --state <directory> --endpoint <socket> --scope <session|workspace-ids> [--hooks]
  workspace herdr run --provider herdr-core --server <https-origin> --device <id> --state <directory> [--endpoint <socket>]
${mapUsage}
  workspace herdr service install --provider herdr-core --server <https-origin> --device <id> --state <directory> [--endpoint <socket>]
  workspace herdr service start|stop|status|remove
  workspace herdr mcp --server <loopback-origin> --workspace <id>
  workspace herdr check --provider herdr-core [--endpoint <socket>] [--watch <seconds>] [--json]
Use a separate state directory for each run. The default herdr-core socket is $XDG_RUNTIME_DIR/herdr-core/default.sock.`;

type ProtocolIO = { input: Readable; stdout: Writable; stderr: Writable };

async function withProtocolOutput(
  { stdout, stderr }: ProtocolIO,
  run: (
    write: (message: string, stop?: AbortSignal) => Promise<void>,
    signal: AbortSignal,
  ) => Promise<void>,
) {
  const failed = new AbortController();
  let outputAbandoned = false;
  const fail = () => failed.abort();
  // Keep the handlers for the lifetime of the CLI streams. A pending write can
  // report an error after collection has already stopped.
  stdout.once("error", fail);
  stderr.on("error", ignoreNoticeError);
  const write = (message: string, stop?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const signal = stop ? AbortSignal.any([failed.signal, stop]) : failed.signal;
      let written = false;
      let drained = false;
      const complete = () => {
        if (!written || !drained) return;
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      const drain = () => {
        drained = true;
        complete();
      };
      const cancel = () => {
        stdout.off("drain", drain);
        if (stop?.aborted && !written) {
          // Node can keep its stdout pipe open after destroy(). Let the CLI exit after cleanup.
          if (stdout === process.stdout) outputAbandoned = true;
          else stdout.destroy();
        }
        reject(signal.reason);
      };
      if (signal.aborted) {
        cancel();
        return;
      }
      signal.addEventListener("abort", cancel, { once: true });
      const ready = stdout.write(message + "\n", (error) => {
        if (error) {
          if (!stop?.aborted) fail();
          return;
        }
        written = true;
        complete();
      });
      if (ready) drain();
      else if (!signal.aborted) stdout.once("drain", drain);
    });
  try {
    await run(write, failed.signal);
  } catch (error) {
    if (!failed.signal.aborted) {
      if (outputAbandoned) throw new ProtocolOutputAbandonedError(undefined, { cause: error });
      throw error;
    }
  } finally {
    if (failed.signal.aborted) stderr.write("The local Herdr output ended.\n");
  }
  return outputAbandoned;
}

function ignoreNoticeError() {
  // A closed notice stream cannot report its error.
}

export async function runHerdrCommand(
  args: readonly string[],
  output: (message: string) => void,
  io: ProtocolIO = { input: process.stdin, stdout: process.stdout, stderr: process.stderr },
) {
  const [verb, ...values] = args;
  if (verb === "map") {
    requirePrivateDiagnostics();
    return runMapCommand(values, output, io);
  }
  if (verb === "status") {
    if (
      values.length &&
      (values.length !== 2 || values[0] !== "--state" || !isAbsolute(values[1]!))
    )
      throw new CliError(usage);
    return output(await collectionStatus(values[1]));
  }
  const installing = verb === "service" && values[0] === "install";
  if (verb === "service" && !installing) {
    if (!values.length && process.env.DEVWS_HERDR_SERVICE) {
      // Keep these handlers through the last asynchronous journal write.
      const fail = () => process.exit(78);
      process.once("uncaughtException", fail);
      let stopped = false;
      io.stdout.once("error", () => {
        if (!stopped) fail();
      });
      process.exitCode = await runService(process.env.DEVWS_HERDR_SERVICE, (message) => {
        stopped = message === "herdr-core collection stopped.";
        output(message);
      }).catch(fail);
      return;
    }
    if (values.length !== 1) throw new CliError(usage);
    return manageService(values[0]!, output);
  }
  const command = installing ? "run" : verb;
  const durable = verb === "login" && values[0] === "--durable";
  const commandArgs = installing || durable ? values.slice(1) : values;
  if (command === "mcp") {
    await withProtocolOutput(io, (write, signal) =>
      runHerdrMcp(commandArgs, write, addAbortSignal(signal, io.input)),
    );
    return;
  }
  if (command === "check") {
    return withProtocolOutput(io, (write) =>
      runHerdrCoreCheck(commandArgs, write, (message) => io.stderr.write(message + "\n")),
    );
  }
  const shareHooks = command === "run" && commandArgs.at(-1) === "--hooks";
  const rest = shareHooks ? commandArgs.slice(0, -1) : commandArgs;
  if (command === undefined || (command === "--help" && !rest.length)) {
    output(`${usage}\n\n${herdrConsent}`);
    return;
  }
  if (command !== "run" && command !== "login" && command !== "logout") throw new CliError(usage);
  requirePrivateDiagnostics();
  const allowed =
    command === "run"
      ? ["--server", "--device", "--state", "--endpoint", "--scope"]
      : durable
        ? ["--server", "--device", "--state"]
        : ["--server", "--device"];
  const options = new Map<string, string>();
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index]!;
    const value = rest[index + 1];
    if ((key !== "--provider" && !allowed.includes(key)) || options.has(key) || !value)
      throw new CliError(usage);
    options.set(key, value);
  }
  const selected = HerdrProvider.safeParse(options.get("--provider") ?? "herdr");
  if (!selected.success) throw new CliError(usage);
  const provider = selected.data;
  const core = provider === "herdr-core";
  if (installing && !core) throw new CliError(usage);
  if (core && (shareHooks || options.has("--scope"))) {
    throw new CliError("herdr-core reads this machine only. Omit --scope and --hooks.");
  }
  const required = core && command === "run" ? ["--server", "--device", "--state"] : allowed;
  if (required.some((key) => !options.has(key))) throw new CliError(usage);
  const server = parseOrigin(options.get("--server"), false);
  const id = HerdrId.safeParse(options.get("--device"));
  if (!id.success) throw new CliError("Specify the enrolled device ID.");
  const target = { provider, server, deviceId: id.data };
  const socket = options.get("--endpoint");
  const endpoint = command === "run" && core ? coreEndpoint(socket) : socket;
  if (installing) {
    return installService(
      { server, deviceId: id.data, directory: options.get("--state")!, endpoint: endpoint! },
      output,
      io,
    );
  }
  const store = createHerdrCredentialStore();
  if (command === "logout") {
    await store.remove(target);
    output("Removed the device credential from your keyring.");
    return;
  }
  if (command === "login") {
    const directory = options.get("--state");
    if (durable && (!directory || !isAbsolute(directory))) throw new CliError(usage);
    const extra = durable
      ? "With durable sessions, the connector sends an irreversible identifier for each terminal place and a random ID for each agent run. It reports confirmed ends. The server can link a run across restarts. A pending request stays on this device for recovery.\n"
      : "";

    const interactive =
      (io.input as NodeJS.ReadStream).isTTY && (io.stderr as NodeJS.WriteStream).isTTY;
    const existing = interactive ? await store.read(target).catch(() => undefined) : undefined;
    const instruction = existing
      ? `Type AGREE to use the saved credential in ${durable ? "durable" : "legacy"} mode. Input is hidden.`
      : "Enter the device credential to agree.";
    io.stderr.write(
      `${core ? "Provider herdr-core on this machine\n" : ""}Server ${server}\nDevice ${target.deviceId}\n\n${herdrConsent}\n${extra}${instruction}\n`,
    );
    const answer = await promptToken(existing ? "Confirmation" : "Herdr device credential", io);
    if (existing && answer !== "AGREE") throw new CliError("Login cancelled. No change.");
    const { credential, expected } = checkHerdrCredential(target.deviceId, existing || answer);
    if (!existing && expected) throw new CliError("Enter the original device credential.");
    let saved = credential;
    if (directory) {
      const state = new HerdrLocalState(directory, Date.now, {}, provider);
      state.approval();
      const binding = bindingFor(server, id.data);
      if (expected) new Sessions(state, binding, provider, expected);
      const marker = Sessions.approve(state, binding, provider);
      saved = "b2." + marker + "." + credential.split(".")[2];
    }
    await store.save(target, saved);
    output("Saved the device credential in your keyring.");
    return;
  }

  const directory = options.get("--state")!;
  const scope = core ? "session" : options.get("--scope")!;
  if (!isAbsolute(directory) || !endpoint || !isAbsolute(endpoint)) throw new CliError(usage);

  const collect = async (
    credential: string,
    signal: AbortSignal,
    write?: (message: string, stop?: AbortSignal) => Promise<void>,
    outputFailed?: AbortSignal,
  ) => {
    const notice = shareHooks ? (message: string) => io.stderr.write(message + "\n") : output;
    const connector = new HerdrConnector(directory, {
      provider,
      notice,
      destination: { ...target, credential },
      shareHooks,
      onDeliveryBlocked: () =>
        notice(
          `${core ? "herdr-core" : "Herdr"} uploads stopped for this run. Check the device enrollment and credential.`,
        ),
    });
    const hookInput = new AbortController();
    let hookTask: Promise<void> | undefined;
    let stopped = false;
    function stop() {
      stopped = true;
      hookInput.abort();
      try {
        connector.stop();
      } catch {
        process.exitCode = 1;
      }
    }

    signal.addEventListener("abort", stop, { once: true });
    outputFailed?.addEventListener("abort", stop, { once: true });
    try {
      connector.approve({ endpoint, scope: scope === "session" ? scope : scope.split(",") });
      if (!stopped) await connector.start();
      if (write && !stopped) {
        hookTask = readHerdrHooks(
          addAbortSignal(hookInput.signal, io.input),
          (value) => connector.observeHook(value),
          write,
          hookInput.signal,
        ).catch(() => {
          if (!hookInput.signal.aborted) notice("The local hook input ended.");
        });
      }
      await connector.finished();
      if (stopped && !outputFailed?.aborted)
        notice(core ? "herdr-core collection stopped." : "Herdr collection stopped.");
      else if (connector.health === "confirmation-required") {
        notice(
          "Herdr continuity ended. Confirm the local endpoint and scope before you run again.",
        );
      } else if (connector.health === "error") {
        throw new CliError("Herdr collection ended with an error.");
      }
    } catch (error) {
      if (
        error instanceof SessionWriteError ||
        (error instanceof LostApprovalError && error.cause instanceof SessionWriteError)
      ) {
        notice(error.message);
        process.exitCode = error instanceof LostApprovalError ? 67 : 69;
        return;
      }
      if (core && error instanceof Error && error.message === "HERDR_CONNECTOR_ACTIVE") {
        throw new CliError("A connector already uses this endpoint.");
      }
      if (error instanceof Error && error.message === "HERDR_UNSAFE_ENDPOINT") {
        throw new CliError(
          "Check the Herdr socket path, ownership, and permissions. Make sure only your user account can access the socket directory (for example, chmod 700).",
        );
      }
      throw error;
    } finally {
      hookInput.abort();
      await hookTask;
      outputFailed?.removeEventListener("abort", stop);
      await connector.close();
    }
  };
  const legacy = core ? undefined : await store.read(target);
  return withRunSignals(async (signal) => {
    const credential =
      legacy ?? (await readCoreLogin({ ...target, directory, endpoint }, false, signal));
    if (credential === undefined) return output("herdr-core collection stopped.");
    return withProtocolOutput(io, (write, failed) =>
      collect(credential, signal, shareHooks ? write : undefined, failed),
    );
  });
}
