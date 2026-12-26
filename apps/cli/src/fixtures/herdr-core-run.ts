import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function startCoreCli(
  t: { after: (cleanup: () => void | Promise<void>) => void },
  runtime: string,
  { origin, cert }: { origin: string; cert: string },
  {
    id,
    credential,
    provider = "herdr-core",
  }: { id: string; credential: string; provider?: "herdr" | "herdr-core" },
  ...extra: string[]
) {
  const child = spawn(
    process.execPath,
    [
      "--import",
      new URL("./herdr-core-keyring.ts", import.meta.url).href,
      fileURLToPath(new URL("../workspace.ts", import.meta.url)),
      "herdr",
      "run",
      "--provider",
      provider,
      "--server",
      origin,
      "--device",
      id,
      "--state",
      join(runtime, "state"),
      ...extra,
    ],
    {
      env: {
        NODE_ENV: "test",
        NODE_EXTRA_CA_CERTS: cert,
        XDG_RUNTIME_DIR: runtime,
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/synthetic",
        TEST_KEY: createHash("sha256")
          .update(JSON.stringify([provider, origin, id]))
          .digest("hex"),
        TEST_VALUE: credential,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const result = { stdout: "", stderr: "" };
  child.stdout.on("data", (chunk: Buffer) => (result.stdout += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (result.stderr += chunk.toString()));
  const ended = once(child, "close").then(([code]) => code as number | null);
  t.after(async () => {
    child.kill("SIGKILL");
    await ended;
  });
  return Object.assign(result, { child, ended });
}
