import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import { assertCatalogTarget, parseCatalogEvidence } from "../../scripts/webhook-db-roles";

const queryStartedAt = "2026-12-08T17:31:36.123456Z";
const args = ["--catalog-evidence", "123", queryStartedAt];
const host = "direct-db.example.invalid";
const base = `postgresql://neondb_owner:synthetic@${host}/devws_dev`;

it("keeps direct authentication as the default and limits catalog evidence to development install and check", () => {
  expect(parseCatalogEvidence("install", "--development", [])).toBeUndefined();
  for (const action of ["install", "check"]) {
    expect(parseCatalogEvidence(action, "--development", args)).toEqual({
      pid: 123,
      queryStartedAt,
    });
    expect(() => parseCatalogEvidence(action, "--test", args)).toThrow("invalid_catalog_evidence");
  }
  for (const action of ["enable", "disable", "provision"]) {
    expect(() => parseCatalogEvidence(action, "--development", args)).toThrow(
      "invalid_catalog_evidence",
    );
  }
});

it("rejects malformed, missing, and extra evidence fields", () => {
  for (const invalid of [
    args.slice(0, 2),
    [...args, "extra"],
    ["--catalog-evidence", "0", queryStartedAt],
    ["--catalog-evidence", "2147483648", queryStartedAt],
    ["--catalog-evidence", "1e2", queryStartedAt],
    ["--catalog-evidence", "123", "2026-12-08T17:31:36Z"],
    ["--catalog-evidence", "123", "2026-99-08T17:31:36.123456Z"],
  ]) {
    expect(() => parseCatalogEvidence("install", "--development", invalid)).toThrow(
      "invalid_catalog_evidence",
    );
  }
});

it("pins the direct operator target and requires certificate verification without URL overrides", () => {
  const valid = `${base}?sslmode=verify-full`;
  expect(assertCatalogTarget(valid, host).hostname).toBe(host);
  for (const invalid of [
    base,
    `${base}?sslmode=require`,
    `${valid}&options=endpoint%3Dother`,
    `${valid}&sslmode=verify-full`,
    valid.replace("neondb_owner", "devws_app_runtime"),
    valid.replace("devws_dev", "neondb"),
    valid.replace(host, host.replace(".", "-pooler.")),
    valid.replace(host, `${host}:5433`),
    valid.replace(host, "lookalike.example"),
    valid.replace("postgresql:", "https:"),
    "not-a-url-with-a-synthetic-secret",
  ]) {
    expect(() => assertCatalogTarget(invalid, host)).toThrow(/^invalid_catalog_target$/);
  }
});

it.each(["https://direct-db.example.invalid", "direct-db-pooler.example.invalid", "secret value"])(
  "rejects a malformed expected host without printing the value",
  (invalid) => {
    expect(() => assertCatalogTarget(`${base}?sslmode=verify-full`, invalid)).toThrow(
      /^WEBHOOK_DEVELOPMENT_DB_HOST must be a direct database hostname$/,
    );
  },
);

it("accepts a DNS name with 253 characters and 63-character labels", () => {
  const maxHost = [63, 63, 63, 61].map((length) => "a".repeat(length)).join(".");
  const url = `${base.replace(host, maxHost)}?sslmode=verify-full`;
  expect(assertCatalogTarget(url, maxHost).hostname).toBe(maxHost);
});

it.each([
  "-bad.example.invalid",
  "bad-.example.invalid",
  "bad..example.invalid",
  "bad_name.example.invalid",
  `${"a".repeat(64)}.example.invalid`,
  [63, 63, 63, 62].map((length) => "a".repeat(length)).join("."),
])("rejects invalid DNS names in both the expected host and URL", (invalid) => {
  const url = `${base.replace(host, invalid)}?sslmode=verify-full`;
  expect(() => assertCatalogTarget(url, invalid)).toThrow(
    /^WEBHOOK_DEVELOPMENT_DB_HOST must be a direct database hostname$/,
  );
  expect(() => assertCatalogTarget(url, host)).toThrow(/^invalid_catalog_target$/);
});

it("reports a missing expected host before it connects", { timeout: 30_000 }, () => {
  const script = resolve(import.meta.dirname, "../../scripts/webhook-db-roles.ts");
  const result = spawnSync(process.execPath, [script, "check", "--development", ...args], {
    env: { NODE_ENV: "test", DIRECT_URL: `${base}?sslmode=verify-full` },
    encoding: "utf8",
  });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe(
    "webhook_db_roles: WEBHOOK_DEVELOPMENT_DB_HOST is required for catalog evidence\n",
  );
});
