import { execFileSync, spawnSync } from "node:child_process";
import {
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { encrypt, isBackupRecipient } from "../../scripts/production-backup.ts";

describe("backup recipient format", () => {
  const classic = "age1" + "q".repeat(58);
  const hybrid = "age1pq1" + "q".repeat(1952);

  it("accepts one native X25519 or post-quantum recipient", () => {
    expect(isBackupRecipient(classic)).toBe(true);
    expect(isBackupRecipient(hybrid)).toBe(true);
  });

  it("rejects other types, invalid lengths, whitespace and multiple recipients", () => {
    for (const value of [
      undefined,
      "",
      "ssh-ed25519 synthetic",
      "ssh-rsa synthetic",
      "AGE-SECRET-KEY-PQ-1SYNTHETIC",
      classic.slice(1),
      classic + "q",
      hybrid.slice(0, -1),
      hybrid + "q",
      hybrid.replace("pq1", "zz1"),
      classic.replace("q", "b"),
      hybrid.replace("qq", "1q"),
      " " + classic,
      hybrid + "\n",
      classic.replace("q", "\t"),
      classic + "," + hybrid,
      hybrid + " " + classic,
      classic + "\n" + classic,
    ]) {
      expect(isBackupRecipient(value)).toBe(false);
    }
  });

  it("reports a fixed message without the value", { timeout: 30_000 }, () => {
    const result = spawnSync(process.execPath, ["scripts/production-backup.ts", "backup", "."], {
      env: { NODE_ENV: "test", PRODUCTION_BACKUP_RECIPIENT: "invalid-synthetic-value" },
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).toBe(
      "::error::Set PRODUCTION_BACKUP_RECIPIENT to one post-quantum or X25519 age recipient without whitespace.",
    );
  });
});

it.for([
  { version: "v1.2.1", reachesInitdb: false },
  { version: "v1.3.", reachesInitdb: false },
  { version: "1.3.invalid", reachesInitdb: false },
  { version: "1.3.0invalid", reachesInitdb: false },
  { version: "1.3.0", reachesInitdb: true },
  { version: "v1.3.0", reachesInitdb: true },
  { version: "v1.4.0", reachesInitdb: true },
  { version: "v1.4.0-rc.1+build.2", reachesInitdb: true },
  { version: "1.3.1+dirty", reachesInitdb: true },
])(
  "checks age $version before a post-quantum restore",
  { timeout: 30_000 },
  ({ version, reachesInitdb }) => {
    const dir = mkdtempSync(join(tmpdir(), "devws-restore-version-"));
    try {
      const identity = join(dir, "identity");
      writeFileSync(identity, "# test\nAGE-SECRET-KEY-PQ-1SYNTHETIC\n");
      writeFileSync(join(dir, "database.dump.age"), "");
      writeFileSync(join(dir, "manifest.json.age"), "");
      const marker = join(dir, "initdb-called");
      writeFileSync(join(dir, "age"), '#!/bin/sh\necho "$AGE_VERSION"\n', { mode: 0o700 });
      writeFileSync(join(dir, "initdb"), '#!/bin/sh\n: > "$MARKER"\nexit 1\n', { mode: 0o700 });
      const restore = join(
        import.meta.dirname,
        "../../../../.github/scripts/test-production-restore.sh",
      );
      const result = spawnSync("bash", [restore, dir, identity], {
        env: {
          NODE_ENV: "test",
          AGE_VERSION: version,
          MARKER: marker,
          PATH: `${dir}:${process.env.PATH}`,
        },
        encoding: "utf8",
      });
      expect(result.status).toBe(1);
      expect(existsSync(marker)).toBe(reachesInitdb);
      if (!reachesInitdb) {
        expect(result.stderr.trim()).toBe(
          "This post-quantum identity requires age 1.3.0 or later. Update age before you restore the backup.",
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

it.for([
  { type: "post-quantum", option: "-pq", prefix: "age1pq1" },
  { type: "X25519", option: "-pq=false", prefix: "age1" },
])(
  "round-trips a synthetic file with a temporary $type identity",
  { timeout: 30_000 },
  async ({ option, prefix }, context) => {
    const version = spawnSync("age", ["--version"], { encoding: "utf8" }).stdout?.trim();
    if (process.env.GITHUB_ACTIONS === "true") {
      expect(version).toBe("v1.4.0");
    } else {
      const [, major, minor] = /^v?(\d+)\.(\d+)\./.exec(version ?? "") ?? [];
      if (!major || Number(major) < 1 || (Number(major) === 1 && Number(minor) < 3)) {
        context.skip("The backup key tests require age 1.3.0 or later for age-keygen -pq.");
      }
    }

    const dir = mkdtempSync(join(tmpdir(), "devws-age-"));
    try {
      const identity = join(dir, "identity");
      const input = join(dir, "input");
      const encrypted = join(dir, "input.age");
      writeFileSync(input, "Synthetic backup data.\n");
      execFileSync("age-keygen", [option, "-o", identity], { stdio: "ignore" });
      const recipient = execFileSync("age-keygen", ["-y", identity], { encoding: "utf8" }).trim();
      expect(recipient.startsWith(prefix)).toBe(true);
      expect(recipient).toHaveLength(option === "-pq" ? 1959 : 62);
      expect(isBackupRecipient(recipient)).toBe(true);
      await encrypt(createReadStream(input), recipient, encrypted, new AbortController().signal);
      const output = execFileSync("age", ["--decrypt", "-i", identity, encrypted], {
        stdio: ["ignore", "pipe", "ignore"],
      });
      expect(output).toEqual(readFileSync(input));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
