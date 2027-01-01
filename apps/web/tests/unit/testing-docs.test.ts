import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const docs = readFileSync(new URL("../../../../docs/testing.md", import.meta.url), "utf8");
const fontFixture = "node apps/web/scripts/with-font-fixture.ts";
const check = "pnpm --filter @devws/web exec node scripts/check-js-budget.ts";

it("uses the selected port in the E2E launcher and recovery commands", () => {
  const server = docs.split("## E2E test server")[1]!.split("\n## ")[0]!;
  expect(server).toContain("start-server.ts <port>");
  expect(server).toContain("http://localhost:<port>");
  expect(server).toContain("http://localhost:3100");
  const recovery = server
    .split("### The selected port is in use")[1]!
    .split("1. Find the process")[0]!;
  expect(recovery).toContain("Set the port of the failed run in this shell first");
  expect(recovery).toContain("`export E2E_PORT=3300`");
  expect(recovery).toContain("`unset E2E_PORT` for the default");
  expect(recovery).toContain("Keep this setting for the next run.");
  expect(server).toContain('ss -ltnp "sport = :${E2E_PORT:-3100}"');
  expect(server).toContain('lsof -nP -iTCP:"${E2E_PORT:-3100}"');
  expect(server).not.toContain("port 3100");
});

describe("local JavaScript budget instructions", () => {
  it.each(["Run the tests", "Run the CI sequence locally"])(
    "places the budget check between the build and E2E in %s",
    (heading) => {
      const section = docs.split(` ${heading} (Implemented`)[1]?.split(/^## /m)[0] ?? "";
      const commands = section.split("\n").map((line) => line.trim());
      const build = commands.findIndex((line) => line.endsWith(`${fontFixture} pnpm build`));
      const budgetCheck = commands.indexOf(check);
      expect(build).toBeGreaterThanOrEqual(0);
      expect(budgetCheck).toBe(build + 1);
      expect(commands.indexOf(`${fontFixture} pnpm test:e2e`)).toBeGreaterThan(budgetCheck);
    },
  );

  it("documents measurement, baseline values, deleted routes, and the final check", () => {
    const procedure = docs
      .split("To update the baseline")[1]
      ?.split("To check the list-query plans")[0];
    expect(procedure).toContain(`${check} --measure`);
    expect(procedure).toMatch(/Compare the measured route sizes and the measured total/);
    expect(procedure).toMatch(/Update the affected route values.*Remove deleted routes/);
    expect(procedure).toContain("Set `total` to the measured unique total.");
    expect(procedure).toContain("Keep `marginBytes` at 8192");
    expect(procedure).toContain("Run the check again without `--measure`.");
  });
});
