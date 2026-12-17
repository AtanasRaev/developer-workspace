import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { runInNewContext } from "node:vm";

export async function measureJavaScript(build: string) {
  const readJson = async (path: string) => JSON.parse(await readFile(join(build, path), "utf8"));
  const { rootMainFiles, polyfillFiles } = (await readJson("build-manifest.json")) as {
    rootMainFiles: string[];
    polyfillFiles: string[];
  };
  if (!rootMainFiles?.length || !Array.isArray(polyfillFiles)) {
    throw new Error("Missing shared JavaScript in the Next.js build manifest.");
  }
  const routePaths = (await readJson("app-path-routes-manifest.json")) as Record<string, string>;
  const allChunks = new Map<string, number>();
  const routes: Record<string, number> = {};

  for (const [entry, route] of Object.entries(routePaths).sort((a, b) =>
    a[1].localeCompare(b[1]),
  )) {
    if (!entry.endsWith("/page")) continue;
    const source = await readFile(
      join(build, "server/app", `${entry}_client-reference-manifest.js`),
      "utf8",
    );
    // Next.js emits a JavaScript assignment for the local build's client reference manifest.
    const scope = {} as {
      __RSC_MANIFEST: Record<string, { entryJSFiles: Record<string, string[]> }>;
    };
    runInNewContext(source, scope, { timeout: 1_000 });
    const manifest = scope.__RSC_MANIFEST[entry];
    if (!manifest || !Object.keys(manifest.entryJSFiles).length) {
      throw new Error(`Missing JavaScript manifest for ${route}.`);
    }
    const chunks = new Set([
      ...rootMainFiles,
      ...polyfillFiles,
      ...Object.values(manifest.entryJSFiles).flat(),
    ]);
    let bytes = 0;
    for (const chunk of chunks) {
      if (!chunk.endsWith(".js")) continue;
      let size = allChunks.get(chunk);
      if (size === undefined) {
        size = (await stat(join(build, chunk))).size;
        allChunks.set(chunk, size);
      }
      bytes += size;
    }
    routes[route] = bytes;
  }
  if (Object.keys(routes).length === 0) throw new Error("No page routes in the Next.js build.");
  return { routes, total: [...allChunks.values()].reduce((sum, size) => sum + size, 0) };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const measured = await measureJavaScript(args.find((arg) => arg !== "--measure") ?? ".next");
  console.table(measured.routes);
  console.log(`Total unique first-load JavaScript: ${measured.total} bytes`);
  if (!args.includes("--measure")) {
    const budget = JSON.parse(
      await readFile(new URL("./js-budget.json", import.meta.url), "utf8"),
    ) as { routes: Record<string, number>; total: number; marginBytes: number };
    for (const [route, actual] of Object.entries(measured.routes)) {
      const baseline = budget.routes[route];
      if (baseline === undefined) {
        console.error(`Missing JavaScript budget for ${route}.`);
        process.exitCode = 1;
      } else if (actual > baseline + budget.marginBytes) {
        console.error(`${route}: ${actual} bytes, allowed ${baseline + budget.marginBytes} bytes`);
        process.exitCode = 1;
      }
    }
    for (const route of Object.keys(budget.routes)) {
      if (!(route in measured.routes)) {
        console.error(`Remove the budget for the deleted route ${route}.`);
        process.exitCode = 1;
      }
    }
    if (measured.total > budget.total + budget.marginBytes) {
      console.error(`Total allowed: ${budget.total + budget.marginBytes} bytes`);
      process.exitCode = 1;
    }
  }
}
