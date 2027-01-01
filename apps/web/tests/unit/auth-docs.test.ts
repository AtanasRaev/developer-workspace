import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const repo = new URL("../../../../", import.meta.url);

it("names the installed Better Auth version in the current instructions", () => {
  const { version } = JSON.parse(
    readFileSync(new URL("../../node_modules/better-auth/package.json", import.meta.url), "utf8"),
  );
  for (const file of ["README.md", "docs/database.md", "docs/security.md"]) {
    const docs = readFileSync(new URL(file, repo), "utf8");
    expect(docs).toContain(`Better Auth ${version}`);
  }
});

it("omits duplicate registration codes from the form documentation", () => {
  const docs = readFileSync(new URL("docs/frontend.md", repo), "utf8");
  expect(docs).not.toContain("`USER_ALREADY_EXISTS`");
  expect(docs).not.toContain("`USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL`");
});

it("includes successful registration in the minimum response time", () => {
  const docs = readFileSync(new URL("docs/security.md", repo), "utf8");
  expect(docs).toMatch(/Successful registration, resend and reset requests[^.]*500 ms/);
});

it("documents registration, activation and sign-in in order", () => {
  const section = readFileSync(new URL("README.md", repo), "utf8")
    .split("### Sign up locally")[1]!
    .split("\n### ")[0]!;
  expect(section).toMatch(
    /\*\*Check your email\*\*[\s\S]+Open the link[\s\S]+\*\*Set password\*\*[\s\S]+\*\*Sign in\*\*[\s\S]+workspace overview/,
  );
});

it("requires mail setup before the first production and development workflows", () => {
  const docs = readFileSync(new URL("docs/deployment.md", repo), "utf8");
  const production = docs.split("### 4. Deploy and invite the first user")[1]!.split("\n### ")[0]!;
  const development = docs.split("### 6. First deployment")[1]!.split("\n## ")[0]!;
  expect(production).toMatch(/authentication mail setup[\s\S]+Deploy production → Run workflow/);
  expect(development).toMatch(
    /authentication mail variables[\s\S]+Deploy development → Run workflow/,
  );
});
