import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isByteCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function parseBudget(value: unknown) {
  if (
    !isRecord(value) ||
    value.marginBytes !== 8192 ||
    !isByteCount(value.total) ||
    !isRecord(value.routes)
  ) {
    throw new Error("Invalid JavaScript budget. Check marginBytes, total, and routes.");
  }
  const routes = new Map<string, number>();
  for (const [route, baseline] of Object.entries(value.routes)) {
    if (!isRoutePath(route) || !isByteCount(baseline)) {
      throw new Error(`Invalid JavaScript budget for ${route}.`);
    }
    routes.set(route, baseline);
  }
  return { marginBytes: value.marginBytes, total: value.total, routes };
}

function isRoutePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\/(?:[\w()[\]@.-]+(?:\/[\w()[\]@.-]+)*)?$/.test(value) &&
    value.split("/").every((part) => part !== "." && part !== "..")
  );
}

function isChunkList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((path) => typeof path === "string" && /^static\/chunks\/[\w-]+\.js$/.test(path))
  );
}

export async function measureJavaScript(build: string) {
  const readJson = async (path: string): Promise<unknown> =>
    JSON.parse(await readFile(join(build, path), "utf8"));
  const shared = await readJson("build-manifest.json");
  if (
    !isRecord(shared) ||
    !isChunkList(shared.rootMainFiles) ||
    !shared.rootMainFiles.length ||
    !isChunkList(shared.polyfillFiles)
  ) {
    throw new Error("Invalid shared JavaScript in the Next.js build manifest.");
  }
  const sharedChunks = new Set([...shared.rootMainFiles, ...shared.polyfillFiles]);

  const routePaths = await readJson("app-path-routes-manifest.json");
  if (!isRecord(routePaths)) throw new Error("Invalid Next.js app route manifest.");
  const pages = new Map<string, string>();
  for (const [entry, route] of Object.entries(routePaths)) {
    if (!isRoutePath(entry) || !isRoutePath(route) || !/\/(page|route)$/.test(entry)) {
      throw new Error("Invalid path in the Next.js app route manifest.");
    }
    if (!entry.endsWith("/page")) continue;
    if (pages.has(route)) throw new Error(`Duplicate page route ${route}.`);
    pages.set(route, entry);
  }
  if (!pages.size) throw new Error("No page routes in the Next.js build.");

  const allChunks = new Map<string, number>();
  const routes: Record<string, number> = {};
  for (const [route, entry] of [...pages].sort(([first], [second]) =>
    first.localeCompare(second),
  )) {
    const source = await readFile(
      join(build, "server/app", `${entry}_client-reference-manifest.js`),
      "utf8",
    );
    // Next.js emits a JavaScript assignment for the local build's client reference manifest.
    const scope = {} as { __RSC_MANIFEST?: unknown };
    runInNewContext(source, scope, { timeout: 1_000 });
    const manifest = isRecord(scope.__RSC_MANIFEST) ? scope.__RSC_MANIFEST[entry] : undefined;
    if (!isRecord(manifest) || !isRecord(manifest.entryJSFiles)) {
      throw new Error(`Invalid JavaScript manifest for ${route}.`);
    }
    const lists = Object.values(manifest.entryJSFiles);
    if (!lists.every(isChunkList)) throw new Error(`Invalid JavaScript file list for ${route}.`);
    const entryChunks = lists.flat();
    if (
      lists.some((list) => list.length === 0) ||
      !entryChunks.some((chunk) => !sharedChunks.has(chunk))
    ) {
      throw new Error(`Missing page JavaScript for ${route}.`);
    }

    let bytes = 0;
    for (const chunk of new Set([...sharedChunks, ...entryChunks])) {
      let size = allChunks.get(chunk);
      if (size === undefined) {
        const file = await stat(join(build, chunk));
        if (!file.isFile()) throw new Error(`JavaScript chunk is not a file: ${chunk}.`);
        size = file.size;
        allChunks.set(chunk, size);
      }
      bytes += size;
    }
    routes[route] = bytes;
  }
  return { routes, total: [...allChunks.values()].reduce((sum, size) => sum + size, 0) };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const measured = await measureJavaScript(args.find((arg) => arg !== "--measure") ?? ".next");
  console.table(measured.routes);
  console.log(`Total unique first-load JavaScript: ${measured.total} bytes`);
  if (!args.includes("--measure")) {
    const budget = parseBudget(
      JSON.parse(await readFile(new URL("./js-budget.json", import.meta.url), "utf8")),
    );
    for (const [route, actual] of Object.entries(measured.routes)) {
      const baseline = budget.routes.get(route);
      if (baseline === undefined) {
        console.error(`Missing JavaScript budget for ${route}.`);
        process.exitCode = 1;
      } else if (actual - baseline > budget.marginBytes) {
        console.error(`${route}: ${actual} bytes, allowed ${baseline + budget.marginBytes} bytes`);
        process.exitCode = 1;
      }
    }
    for (const route of budget.routes.keys()) {
      if (!Object.hasOwn(measured.routes, route)) {
        console.error(`Remove the budget for the deleted route ${route}.`);
        process.exitCode = 1;
      }
    }
    if (measured.total - budget.total > budget.marginBytes) {
      console.error(`Total allowed: ${budget.total + budget.marginBytes} bytes`);
      process.exitCode = 1;
    }
  }
}
