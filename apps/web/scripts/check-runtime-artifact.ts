import { readFile, readdir, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

const next = ".next";
const standalone = join(next, "standalone");
const operatorFiles = new Set(["admin-role.ts", "admin-role-operation.ts"]);

async function readTrace(path: string): Promise<{ files: string[] }> {
  return JSON.parse(await readFile(path, "utf8"));
}

// Turbopack can list these files in the proxy trace despite outputFileTracingExcludes.
// Remove these two source paths from that trace and from the copies Next already made.
const proxyTracePath = join(next, "server", "middleware.js.nft.json");
const proxyTrace = await readTrace(proxyTracePath);
const operatorPaths = [...operatorFiles].map((file) => resolve("scripts", file));
const proxyFiles = proxyTrace.files.filter(
  (file) => !operatorPaths.includes(resolve(dirname(proxyTracePath), file)),
);
if (proxyFiles.length !== proxyTrace.files.length) {
  await writeFile(proxyTracePath, JSON.stringify({ ...proxyTrace, files: proxyFiles }));
  for (const path of operatorPaths) {
    await rm(join(standalone, relative(resolve("../.."), path)), { force: true });
  }
}

for (const file of await readdir(next, { recursive: true })) {
  if (file.startsWith(`standalone${sep}`)) {
    if (operatorFiles.has(basename(file))) {
      throw new Error("The standalone build contains the local role command.");
    }
  } else if (file.endsWith(".nft.json")) {
    const trace = await readTrace(join(next, file));
    if (trace.files.some((source) => operatorFiles.has(basename(source)))) {
      throw new Error("A runtime trace contains the local role command.");
    }
  }
}
