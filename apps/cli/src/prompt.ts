import { createInterface } from "node:readline";
import { CliError } from "./error.ts";
import type { Readable, Writable } from "node:stream";

export function promptToken(label = "Project token", io?: { input: Readable; stderr: Writable }) {
  const stdin = (io?.input ?? process.stdin) as NodeJS.ReadStream;
  const stderr = (io?.stderr ?? process.stderr) as NodeJS.WriteStream;
  if (!stdin.isTTY || !stderr.isTTY) {
    throw new CliError(`Use an interactive terminal to enter the ${label.toLowerCase()}.`);
  }

  return new Promise<string>((resolve, reject) => {
    const wasRaw = stdin.isRaw;
    let value = "";

    function finish(cancelled: boolean, reason = "Token entry was cancelled.") {
      stdin.removeListener("data", read);
      stdin.removeListener("end", cancel);
      stdin.removeListener("error", cancel);
      process.removeListener("SIGINT", cancel);
      process.removeListener("SIGTERM", cancel);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      stderr.write("\n");
      if (cancelled) reject(new CliError(reason));
      else resolve(value);
    }

    function cancel() {
      finish(true);
    }

    function read(chunk: Buffer) {
      for (const byte of chunk) {
        if (byte === 3 || byte === 4) return cancel();
        if (byte === 10 || byte === 13) return finish(false);
        if (byte === 8 || byte === 127) value = value.slice(0, -1);
        else if (byte < 32 || byte >= 127)
          return finish(
            true,
            "Token entry was cancelled because a key is not accepted. Use only letters, digits and symbols on a standard US keyboard. Do not use arrow keys, Esc, Tab or other keyboard layouts.",
          );
        else if (value.length >= 100)
          return finish(true, "Token entry was cancelled. The limit is 100 characters.");
        else value += String.fromCharCode(byte);
      }
    }

    stdin.setRawMode(true);
    stderr.write(`${label}: `);
    stdin.once("end", cancel);
    stdin.once("error", cancel);
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
    stdin.on("data", read);
    stdin.resume();
  });
}

export async function confirmYes(
  { input, stderr }: { input: Readable; stderr: Writable },
  message: string,
) {
  if (!(input as NodeJS.ReadStream).isTTY || !(stderr as NodeJS.WriteStream).isTTY)
    throw new CliError("Use an interactive terminal to confirm.");
  stderr.write(message);
  const lines = createInterface({ input, terminal: false });
  try {
    const answer = await lines[Symbol.asyncIterator]().next();
    return answer.value === "yes";
  } finally {
    lines.close();
  }
}
