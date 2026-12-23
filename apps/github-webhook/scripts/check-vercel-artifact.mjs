import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const outputDirectory = process.argv[2];
assert.ok(outputDirectory, "Pass the Vercel build output directory");
assert.equal(process.env.VERCEL, "1");
assert.equal(process.env.VERCEL_ENV, "production");
for (const name of [
  "GITHUB_WEBHOOK_SECRET",
  "GITHUB_APP_WEBHOOK_SECRET",
  "GITHUB_APP_ID",
  "GITHUB_WEBHOOK_DATABASE_URL",
  "GITHUB_WEBHOOK_DATABASE_HOST",
]) {
  assert.ok(!(name in process.env), "Use an environment with no receiver configuration");
}

const output = resolve(outputDirectory);
const files = await readdir(join(output, "static"), { recursive: true });
assert.deepEqual(
  files.filter((file) => file !== ".gitkeep"),
  [],
  "The receiver must not serve static project files",
);

for (const name of ["webhook", "app-webhook"]) {
  const functionDirectory = join(output, "functions", "api", "github", name + ".func");
  const config = JSON.parse(await readFile(join(functionDirectory, ".vc-config.json"), "utf8"));
  assert.equal(config.runtime, "nodejs24.x");
  assert.equal(config.maxDuration, 8);
  assert.match(config.handler, /\.js$/u);

  const { default: endpoint } = await import(
    pathToFileURL(join(functionDirectory, config.handler)).href
  );
  const response = await endpoint.fetch(
    new Request("https://receiver.invalid/api/github/" + name, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }),
  );
  const pilot = name === "webhook";
  assert.equal(response.status, pilot ? 503 : 404);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), {
    outcome: pilot ? "temporarily_unavailable" : "unknown_path",
  });
  console.log("Packaged receiver returned the expected HTTP " + response.status);
}
