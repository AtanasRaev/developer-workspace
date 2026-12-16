import { isAbsolute } from "node:path";
import { addAbortSignal } from "node:stream";
import { HerdrId } from "@devws/contracts/herdr-values";
import { createHerdrCredentialStore } from "./credential-store.ts";
import { CliError } from "./error.ts";
import { HerdrConnector } from "./herdr-connector.ts";
import { checkHerdrCredential } from "./herdr-delivery.ts";
import { readHerdrHooks } from "./herdr-hooks.ts";
import { runHerdrMcp } from "./herdr-mcp.ts";
import { requirePrivateDiagnostics } from "./private-diagnostics.ts";
import { promptToken } from "./prompt.ts";
import { parseOrigin } from "./state.ts";

const usage =
  "Use workspace herdr login|logout --server <https-origin> --device <id>, workspace herdr run --server <https-origin> --device <id> --state <directory> --endpoint <socket> --scope <session|workspace-ids> [--hooks], or workspace herdr mcp --server <loopback-origin> --workspace <id>.";

export async function runHerdrCommand(args: readonly string[], output: (message: string) => void) {
  const [command, ...commandArgs] = args;
  if (command === "mcp") {
    await runHerdrMcp(
      commandArgs,
      (message) =>
        new Promise<void>((resolve, reject) => {
          process.stdout.write(message + "\n", (error) => (error ? reject(error) : resolve()));
        }),
    );
    return;
  }
  const shareHooks = command === "run" && commandArgs.at(-1) === "--hooks";
  const rest = shareHooks ? commandArgs.slice(0, -1) : commandArgs;
  if (command === undefined || (command === "--help" && !rest.length)) {
    output(usage);
    return;
  }
  if (command !== "run" && command !== "login" && command !== "logout") throw new CliError(usage);
  requirePrivateDiagnostics();
  const allowed =
    command === "run"
      ? ["--server", "--device", "--state", "--endpoint", "--scope"]
      : ["--server", "--device"];
  const options = new Map<string, string>();
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index]!;
    const value = rest[index + 1];
    if (!allowed.includes(key) || options.has(key) || !value) throw new CliError(usage);
    options.set(key, value);
  }
  if (options.size !== allowed.length) throw new CliError(usage);
  const server = parseOrigin(options.get("--server"), false);
  const id = HerdrId.safeParse(options.get("--device"));
  if (!id.success) throw new CliError("Specify the enrolled device ID.");
  const target = { server, deviceId: id.data };
  const store = createHerdrCredentialStore();
  if (command === "logout") {
    await store.remove(target);
    output("Removed the device credential from your keyring.");
    return;
  }
  if (command === "login") {
    output(`Server ${server}\nDevice ${target.deviceId}`);
    const credential = await promptToken("Herdr device credential");
    checkHerdrCredential(target.deviceId, credential);
    await store.save(target, credential);
    output("Saved the device credential in your keyring.");
    return;
  }

  const directory = options.get("--state")!;
  const endpoint = options.get("--endpoint")!;
  const scope = options.get("--scope")!;
  if (!isAbsolute(directory) || !isAbsolute(endpoint)) throw new CliError(usage);

  const credential = await store.read(target);
  const connector = new HerdrConnector(directory, {
    destination: { ...target, credential },
    shareHooks,
    onDeliveryBlocked: () =>
      output("Herdr uploads stopped for this run. Check the device enrollment and credential."),
  });
  const hookInput = new AbortController();
  let hookTask: Promise<void> | undefined;
  let stopped = false;
  function stop() {
    stopped = true;
    try {
      connector.stop();
    } catch {
      process.exitCode = 1;
    }
  }

  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    connector.approve({ endpoint, scope: scope === "session" ? scope : scope.split(",") });
    if (!stopped) await connector.start();
    if (shareHooks && !stopped) {
      hookTask = readHerdrHooks(
        addAbortSignal(hookInput.signal, process.stdin),
        (value) => connector.observeHook(value),
        output,
      ).catch(() => {
        if (!hookInput.signal.aborted) process.stderr.write("The local hook input ended.\n");
      });
    }
    await connector.finished();
    if (stopped) output("Herdr collection stopped.");
    else if (connector.health === "confirmation-required") {
      output("Herdr continuity ended. Confirm the local endpoint and scope before you run again.");
    } else if (connector.health === "error")
      throw new CliError("Herdr collection ended with an error.");
  } finally {
    hookInput.abort();
    await hookTask;
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    await connector.close();
  }
}
