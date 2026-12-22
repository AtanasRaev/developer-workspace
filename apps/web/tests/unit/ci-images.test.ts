import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "../../../..");
const postgres = parse(readFileSync(join(root, "compose.yaml"), "utf8")).services.postgres
  .image as string;
const hub = postgres.replace("public.ecr.aws/docker/", "docker.io/");
const timeout = { timeout: 30_000 };
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "devws-ci-images-"));
  mkdirSync(join(dir, ".github"));
  mkdirSync(join(dir, "temp"));
  mkdirSync(join(dir, "apps/web"), { recursive: true });
  for (const file of ["compose.yaml", "apps/web/Dockerfile"]) {
    copyFileSync(join(root, file), join(dir, file));
  }
  writeFileSync(join(dir, "sleep"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  writeFileSync(
    join(dir, "docker"),
    `#!/bin/bash
set -eu
echo "$*" >> "$RUNNER_TEMP/calls"
case "$1" in
  pull)
    case "$SCENARIO:$3" in
      both:*|first:docker.io/*|slim:docker.io/*-slim@*) echo "429 Too Many Requests" >&2; exit 1 ;;
      corrupt:*) echo "failed to verify digest" >&2; exit 1 ;;
    esac ;;
  image)
    if [[ $SCENARIO == wrong ]]; then
      echo "postgres@sha256:${"0".repeat(64)}"
    else
      ref="\${!#}"
      echo "repo@\${ref##*@}"
    fi ;;
  run) ;;
  inspect) echo "running $HEALTH" ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o755 },
  );
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(scenario: string, mode = "postgres", health = "healthy") {
  const result = spawnSync(join(root, ".github/scripts/ci-images.sh"), [mode], {
    cwd: dir,
    encoding: "utf8",
    timeout: 15_000,
    env: {
      NODE_ENV: "test",
      PATH: `${dir}:${process.env.PATH}`,
      RUNNER_TEMP: join(dir, "temp"),
      GITHUB_ENV: join(dir, "env"),
      SCENARIO: scenario,
      HEALTH: health,
    },
  });
  expect(result.error).toBeUndefined();
  const calls = readFileSync(join(dir, "temp/calls"), "utf8").trim().split("\n");
  const pulls = calls.filter((line) => line.startsWith("pull "));
  const start = calls.find((line) => line.startsWith("run "));
  return { ...result, pulls, start };
}

it.each(["ok", "first"])("starts the verified database image (%s)", timeout, (scenario) => {
  const result = run(scenario);
  const selected = scenario === "ok" ? hub : postgres;
  expect(result.status).toBe(0);
  expect(result.pulls).toEqual(
    (scenario === "ok" ? [hub] : [hub, postgres]).map((pin) => `pull --quiet ${pin}`),
  );
  expect(result.stderr).toContain(`Using ${selected}`);
  expect(result.start).toContain("--pull=never");
  expect(result.start).toContain("127.0.0.1:5432:5432");
  expect(result.start).toContain("--env POSTGRES_USER=devws_test_owner --env POSTGRES_PASSWORD ");
  expect(result.start).toContain("--env POSTGRES_DB=devws_test");
  expect(result.start).toContain("--health-cmd pg_isready -U devws_test_owner -d devws_test");
  expect(result.start).toContain(
    `--health-interval 5s --health-timeout 5s --health-retries 20 ${selected}`,
  );
});

it.each([
  ["both", 2, "Both registries failed"],
  ["wrong", 1, "Digest mismatch"],
  ["corrupt", 1, "failed to verify digest"],
] as const)("stops before startup on %s", timeout, (scenario, count, message) => {
  const result = run(scenario);
  expect(result.status).toBe(1);
  expect(result.pulls).toHaveLength(count);
  expect(result.start).toBeUndefined();
  expect(result.stderr).toContain(message);
});

it.each(["unhealthy", "starting"])("fails if PostgreSQL stays %s", timeout, (health) => {
  const result = run("ok", "postgres", health);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(health === "starting" ? "Timed out" : "failed to start");
});

it("selects each Compose image independently and keeps both Node.js pins", timeout, () => {
  const result = run("slim", "compose");
  expect(result.status).toBe(0);
  expect(result.pulls).toHaveLength(4);
  expect(readFileSync(join(dir, "env"), "utf8")).toBe(
    `COMPOSE_FILE=compose.yaml:${dir}/temp/images.yaml\n`,
  );
  const { services } = parse(readFileSync(join(dir, "temp/images.yaml"), "utf8"));
  const build = { dockerfile: services.web.build.dockerfile as string };
  expect(build.dockerfile).toMatch(/^\.github\/Dockerfile\.\w+$/);
  expect(services).toEqual({
    postgres: { image: hub, pull_policy: "never" },
    migrate: { build },
    web: { build },
  });
  const original = readFileSync(join(root, "apps/web/Dockerfile"), "utf8");
  expect(readFileSync(join(dir, build.dockerfile), "utf8")).toBe(
    original.replace("public.ecr.aws/docker/", "docker.io/"),
  );
});
