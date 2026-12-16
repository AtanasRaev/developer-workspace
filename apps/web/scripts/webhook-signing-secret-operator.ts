import { randomBytes } from "node:crypto";
import { closeSync, openSync, writeSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import {
  developmentVercelTarget,
  receiverSigningSecretVercelApi,
} from "./runtime-credential-operator.ts";

export const stagingConfirmation = "stage and display the receiver signing secret";
export const handoffConfirmation = "secret received privately";

type PrivateTerminal = {
  confirm: () => Promise<string>;
  show: (secret: string) => void;
  acknowledge: () => Promise<string>;
  signal: AbortSignal;
};

export async function stageWebhookSigningSecret(
  vercel: ReturnType<typeof receiverSigningSecretVercelApi>,
  terminal: PrivateTerminal,
) {
  let phase: "preflight_failed" | "cancelled" | "write_unconfirmed" | "handoff_unconfirmed" =
    "preflight_failed";
  try {
    await vercel.preflight();
    phase = "cancelled";
    if (terminal.signal.aborted || (await terminal.confirm()) !== stagingConfirmation) {
      return phase;
    }
    if (terminal.signal.aborted) return phase;

    phase = "preflight_failed";
    await vercel.preflight();
    if (terminal.signal.aborted) return "cancelled";

    const secret = randomBytes(32).toString("base64url");
    phase = "write_unconfirmed";
    // Finish the read-back if cancellation arrives after dispatch. Never repeat the POST.
    await vercel.createAndConfirm(secret);

    phase = "handoff_unconfirmed";
    if (terminal.signal.aborted) return phase;
    terminal.show(secret);
    return (await terminal.acknowledge()) === handoffConfirmation && !terminal.signal.aborted
      ? "staged_and_received"
      : phase;
  } catch {
    // A provider or terminal exception can contain a credential. Return only a fixed status.
    return phase;
  }
}

async function main() {
  if (
    process.versions.node.split(".")[0] !== "24" ||
    process.argv.length !== 2 ||
    process.execArgv.join(" ") !== "--disable-sigusr1" ||
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    !process.stderr.isTTY ||
    [
      "NODE_OPTIONS",
      "NODE_DEBUG",
      "NODE_DEBUG_NATIVE",
      "NODE_V8_COVERAGE",
      "NODE_TLS_REJECT_UNAUTHORIZED",
      "NODE_USE_ENV_PROXY",
      "SSLKEYLOGFILE",
      "DEBUG",
    ].some((name) => process.env[name] !== undefined)
  ) {
    throw new Error("unsafe_invocation");
  }

  const vercel = developmentVercelTarget("devws_webhook_receiver");

  // Open the controlling terminal before the write. Never send the value to stdout or stderr.
  const tty = openSync("/dev/tty", "w");
  const muted = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  const reader = createInterface({
    input: process.stdin,
    output: muted,
    terminal: true,
    historySize: 0,
  });
  const cancelled = new AbortController();
  const cancel = () => cancelled.abort();
  reader.on("SIGINT", cancel);
  reader.on("close", cancel);
  process.on("SIGINT", cancel);
  process.on("SIGTERM", cancel);
  async function ask(prompt: string) {
    process.stderr.write(prompt + "\n");
    return reader.question("", {
      signal: AbortSignal.any([cancelled.signal, AbortSignal.timeout(120_000)]),
    });
  }

  try {
    const token = await ask("Enter the authorized nasko5 Vercel API token in this hidden prompt.");
    const api = receiverSigningSecretVercelApi({ ...vercel, token });
    const status = await stageWebhookSigningSecret(api, {
      confirm: () =>
        ask(
          "Use only an unrecorded private owner terminal without screen sharing. " +
            "The tool displays the secret in this terminal after confirming the Vercel write. " +
            "Keep it private and never paste it into chat. To continue, type " +
            stagingConfirmation,
        ),
      show(secret) {
        const message =
          "\nPrivate receiver signing secret. Never paste it into chat.\n" + secret + "\n";
        if (writeSync(tty, message) !== Buffer.byteLength(message)) {
          throw new Error("incomplete_private_display");
        }
      },
      acknowledge: () =>
        ask(
          "Keep the secret private for later owner entry. To confirm receipt, type " +
            handoffConfirmation,
        ),
      signal: cancelled.signal,
    });
    process.stderr.write(`webhook_signing_secret: ${status}\n`);
    process.exitCode = status === "staged_and_received" ? 0 : 1;
  } finally {
    process.off("SIGTERM", cancel);
    process.off("SIGINT", cancel);
    reader.close();
    closeSync(tty);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => {
    process.stderr.write("webhook_signing_secret: operator_stopped_check_state\n");
    process.exitCode = 1;
  });
}
