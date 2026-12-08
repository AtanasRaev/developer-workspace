import { expect, it } from "vitest";
import { assertCatalogTarget, parseCatalogEvidence } from "../../scripts/webhook-db-roles";

const queryStartedAt = "2026-12-08T17:31:36.123456Z";
const args = ["--catalog-evidence", "123", queryStartedAt];
const host = "ep-holy-grass-bhq8xvrq.c-10.eu-central-1.aws.neon.tech";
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
  expect(assertCatalogTarget(valid).hostname).toBe(host);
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
    expect(() => assertCatalogTarget(invalid)).toThrow(/^invalid_catalog_target$/);
  }
});
