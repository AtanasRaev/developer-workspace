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

    function finish(cancelled: boolean) {
      stdin.removeListener("data", read);
      stdin.removeListener("end", cancel);
      stdin.removeListener("error", cancel);
      process.removeListener("SIGINT", cancel);
      process.removeListener("SIGTERM", cancel);
      stdin.setRawMode(wasRaw);
      stdin.pause();
      stderr.write("\n");
      if (cancelled) reject(new CliError("Token entry was cancelled."));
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
        else if (byte >= 32 && byte < 127 && value.length < 100) value += String.fromCharCode(byte);
        else return cancel();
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
