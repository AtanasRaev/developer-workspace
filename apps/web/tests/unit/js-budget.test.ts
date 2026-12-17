import { spawnSync } from "node:child_process";
import { copyFile, mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { measureJavaScript, parseBudget } from "../../scripts/check-js-budget";

const budget = { marginBytes: 8192, total: 40, routes: { "/": 35, "/projects": 40 } };

describe("JavaScript budget values", () => {
  it("accepts nonnegative safe integers and the fixed margin", () => {
    expect(parseBudget({ ...budget, total: 0 }).total).toBe(0);
  });

  it.each([undefined, "8192", 8191])("rejects marginBytes %j", (marginBytes) => {
    expect(() => parseBudget({ ...budget, marginBytes })).toThrow("Invalid JavaScript budget");
  });

  it.each([undefined, "40", -1, 0.1, Number.MAX_SAFE_INTEGER + 1])(
    "rejects total and route byte counts of %j",
    (value) => {
      expect(() => parseBudget({ ...budget, total: value })).toThrow("Invalid JavaScript budget");
      expect(() => parseBudget({ ...budget, routes: { "/": value } })).toThrow(
        "Invalid JavaScript budget for /.",
      );
    },
  );

  it.each([undefined, "routes", []])("rejects a routes value of %j", (routes) => {
    expect(() => parseBudget({ ...budget, routes })).toThrow("Invalid JavaScript budget");
  });
});

describe("JavaScript measurement", () => {
  let build: string;
  const entry = "/(app)/page";
  const root = "static/chunks/root.js";
  const page = "static/chunks/page.js";

  async function writeRouteManifest(value: unknown) {
    await writeFile(join(build, "app-path-routes-manifest.json"), JSON.stringify(value));
  }

  async function writePageManifest(entryJSFiles: unknown) {
    await writeFile(
      join(build, "server/app", `${entry}_client-reference-manifest.js`),
      `globalThis.__RSC_MANIFEST = ${JSON.stringify({ [entry]: { entryJSFiles } })};`,
    );
  }

  beforeEach(async () => {
    build = await mkdtemp(join(tmpdir(), "devws-js-budget-"));
    await mkdir(join(build, "server/app/(app)"), { recursive: true });
    await mkdir(join(build, "static/chunks"), { recursive: true });
    await writeFile(join(build, root), "root");
    await writeFile(join(build, page), "page");
    await writeFile(
      join(build, "build-manifest.json"),
      JSON.stringify({ rootMainFiles: [root], polyfillFiles: [] }),
    );
    await writeRouteManifest({ [entry]: "/", "/api/v1/health/route": "/api/v1/health" });
  });

  afterEach(async () => {
    await rm(build, { recursive: true, force: true });
  });

  it("counts duplicate chunk paths only once", async () => {
    await writePageManifest({ "[project]/layout": [root], "[project]/page": [page, root] });
    await expect(measureJavaScript(build)).resolves.toEqual({ routes: { "/": 8 }, total: 8 });
  });

  it("rejects entry lists that contain only root JavaScript", async () => {
    await writePageManifest({ "[project]/layout": [root], "[project]/page": [root] });
    await expect(measureJavaScript(build)).rejects.toThrow("Missing page JavaScript for /.");
  });

  it("rejects entry lists that contain only root JavaScript and polyfills", async () => {
    const polyfill = "static/chunks/polyfill.js";
    await writeFile(join(build, polyfill), "polyfill");
    await writeFile(
      join(build, "build-manifest.json"),
      JSON.stringify({ rootMainFiles: [root], polyfillFiles: [polyfill] }),
    );
    await writePageManifest({ "[project]/layout": [root], "[project]/page": [polyfill] });
    await expect(measureJavaScript(build)).rejects.toThrow("Missing page JavaScript for /.");
  });

  it("fails the budget command when the checked-in JSON has a string margin", async () => {
    await writePageManifest({ "[project]/page": [page] });
    const script = join(build, "check-js-budget.ts");
    const baseline = join(build, "js-budget.json");
    await copyFile(new URL("../../scripts/check-js-budget.ts", import.meta.url), script);
    await writeFile(baseline, JSON.stringify({ ...budget, routes: { "/": 8 }, total: 8 }));
    expect(spawnSync(process.execPath, [script, build]).status).toBe(0);

    await writeFile(
      baseline,
      JSON.stringify({ ...budget, marginBytes: "8192", routes: { "/": 8 }, total: 8 }),
    );
    const result = spawnSync(process.execPath, [script, build], { encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Invalid JavaScript budget");
  });

  it("rejects nonempty entry keys with empty JavaScript lists", async () => {
    await writePageManifest({ "[project]/layout": [], "[project]/page": [] });
    await expect(measureJavaScript(build)).rejects.toThrow("Missing page JavaScript for /.");
  });

  it("rejects an empty JavaScript list even if another entry has chunks", async () => {
    await writePageManifest({ "[project]/layout": [root], "[project]/page": [] });
    await expect(measureJavaScript(build)).rejects.toThrow("Missing page JavaScript for /.");
  });

  it.each([null, [], { page: "static/chunks/page.js" }])(
    "rejects entryJSFiles %j",
    async (files) => {
      await writePageManifest(files);
      await expect(measureJavaScript(build)).rejects.toThrow(/Invalid JavaScript/);
    },
  );

  it.each(["static/chunks/page.css", "static/chunks/../../page.js", "/static/chunks/page.js"])(
    "rejects the chunk path %s",
    async (path) => {
      await writePageManifest({ "[project]/page": [page, path] });
      await expect(measureJavaScript(build)).rejects.toThrow("Invalid JavaScript file list for /.");
    },
  );

  it("rejects a route entry outside the build directory", async () => {
    await writeRouteManifest({ "/../../page": "/" });
    await expect(measureJavaScript(build)).rejects.toThrow("Invalid path");
  });
});
