import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "../../../..");
const postgres = parse(readFileSync(join(root, "compose.yaml"), "utf8")).services.postgres
  .image as string;
const onHub = (pin: string) => pin.replace("public.ecr.aws/docker/", "docker.io/");
const hub = onHub(postgres);
const dockerfile = readFileSync(join(root, "apps/web/Dockerfile"), "utf8");
const build = dockerfile.match(/^ARG NODE_BUILD_IMAGE=(\S+)/m)![1]!;
const slim = dockerfile.match(/^ARG NODE_WEB_IMAGE=(\S+)/m)![1]!;
const timeout = { timeout: 30_000 };
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "devws-ci-images-"));

  mkdirSync(join(dir, "temp"));
  mkdirSync(join(dir, "apps/web"), { recursive: true });
  for (const file of ["compose.yaml", "apps/web/Dockerfile"]) {
    copyFileSync(join(root, file), join(dir, file));
  }
  writeFileSync(join(dir, "temp/calls"), "");
  // Scale real GNU timeouts so a hung command cannot stall the suite.
  writeFileSync(
    join(dir, "timeout"),
    `#!/bin/bash
echo "$*" >> "$RUNNER_TEMP/calls"
case "$SCENARIO:$*" in
  stuck:*"180 docker pull --quiet docker.io/"*|timeout:*"180 docker pull --quiet docker.io/"*|blocked:*"30 docker run "*)
    set -- "\${@/--kill-after=5/--kill-after=0.1}"
    set -- "\${@:1:2}" 0.3 "\${@:4}" ;;
  *:"120 "*) if [[ $HEALTH == "running starting" ]]; then shift; set -- 0.5 "$@"; fi ;;
  delayed:*"docker image inspect"*) set -- "\${@/10/0.2}" ;;
  slow:*"docker inspect"*) set -- "\${@/5/0.2}" ;;
esac
exec /usr/bin/timeout "$@"
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(dir, "docker"),
    `#!/bin/bash
set -eu
echo "$*" >> "$RUNNER_TEMP/calls"
case "$1" in
  pull)
    case "$SCENARIO:$3" in
      both:*|first:docker.io/*|slim:docker.io/*-slim@*|public.ecr.aws/*:docker.io/*)
        printf 'first line\\n::error::example\\nlast line\\n' >&2; exit 42 ;;
      stuck:docker.io/*) trap '' TERM; sleep 3 ;;
      timeout:docker.io/*) sleep 3 ;;
    esac ;;
  image)
    if [[ $SCENARIO == delayed ]]; then sleep 1; fi
    ref="\${!#}"
    case "$SCENARIO" in
      "$ref") echo "repo@sha256:${"0".repeat(64)}" ;;
      missing) exit 0 ;;
      *) echo "repo@\${ref##*@}"; if [[ $SCENARIO == unreadable ]]; then exit 42; fi ;;
    esac ;;
  run)
    case "$SCENARIO" in
      name) exit 125 ;;
      conflict) echo "test-id" > "$3"; exit 125 ;;
      blocked) trap '' TERM; sleep 3 ;;
    esac ;;
  inspect)
    if [[ $3 == *ExitCode* ]]; then echo "PostgreSQL exit code: 17"; exit 0; fi
    if [[ $SCENARIO == slow ]]; then /bin/sleep 1; fi
    echo "$HEALTH" ;;
  logs) echo "synthetic startup error" ;;
  *) exit 2 ;;
esac
`,
    { mode: 0o755 },
  );
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function run(scenario: string, mode = "postgres", health = "running healthy") {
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
  return { ...result, calls, pulls, start };
}

it("rejects an unknown mode", () => {
  expect(run("ok", "unknown").status).toBe(2);
});

it.each(["ok", "first"])("starts the verified database image (%s)", timeout, (scenario) => {
  const result = run(scenario);
  const selected = scenario === "ok" ? hub : postgres;
  expect(result.status).toBe(0);
  expect(result.pulls).toEqual(
    (scenario === "ok" ? [hub] : [hub, postgres]).map((pin) => `pull --quiet ${pin}`),
  );
  expect(result.stderr).toContain(`Using ${selected}`);
  expect(result.start).toContain("--detach --pull=never --name devws-test");
  expect(result.start).toContain("127.0.0.1:5432:5432");
  expect(result.start).toContain("--env POSTGRES_USER=devws_test_owner --env POSTGRES_PASSWORD ");
  expect(result.start).toContain("--env POSTGRES_DB=devws_test");
  expect(result.start).toContain(
    "--health-cmd pg_isready -h 127.0.0.1 -U devws_test_owner -d devws_test",
  );
  expect(result.start).toContain(
    `--health-interval 5s --health-timeout 5s --health-retries 20 ${selected}`,
  );
});

it("reports each failure and stops after two pulls", timeout, () => {
  const result = run("both");
  expect(result.status).toBe(1);
  expect(result.pulls).toEqual([hub, postgres].map((pin) => `pull --quiet ${pin}`));
  expect(result.start).toBeUndefined();
  expect(result.stderr).toContain(`::warning::Pull failed for ${hub} (exit 42)`);
  const block =
    /::stop-commands::([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\nfirst line\n::error::example\nlast line\n\n::\1::/g;
  const markers = Array.from(result.stderr.matchAll(block), (match) => match[1]);
  expect(markers).toHaveLength(2);
  expect(new Set(markers).size).toBe(2);
  expect(result.stderr).toContain("Both registries failed");
});

const images = [postgres, build, slim].flatMap((pin) => [onHub(pin), pin]);
it.each([...images, "missing", "unreadable", "delayed"])(
  "rejects a bad digest for %s",
  timeout,
  (scenario) => {
    const result = run(scenario, scenario.includes("/node:") ? "compose" : "postgres");
    expect(result.status).toBe(1);
    const image = images.includes(scenario) ? scenario : hub;
    expect(result.stderr).toContain(`Digest mismatch for ${image}`);
    expect(result.pulls.at(-1)).toBe(`pull --quiet ${image}`);
    expect(result.start).toBeUndefined();
    expect(existsSync(join(dir, "env"))).toBe(false);
  },
);

it.each(["timeout", "stuck", "blocked"])("bounds Docker commands (%s)", timeout, (scenario) => {
  const result = run(scenario);
  expect(result.status).toBe(scenario === "blocked" ? 137 : 0);
  expect(result.pulls).toHaveLength(scenario === "blocked" ? 1 : 2);
  expect(result.stderr).toContain(scenario === "timeout" ? "exit 124" : "exit 137");
  if (scenario !== "timeout") expect(result.stderr).toContain("timeout: sending signal KILL");
});

it.each(["running unhealthy", "exited unhealthy", "running starting"])(
  "reports the exit code and startup logs for %s",
  timeout,
  (state) => {
    const result = run("ok", "postgres", state);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(state === "running starting" ? "Timed out" : "failed to start");
    expect(result.stderr).toContain("PostgreSQL exit code: 17");
    expect(result.calls).toContain("logs --tail 20 devws-test");
    expect(result.stderr).toContain("synthetic startup error");
  },
);

it.each(["name", "conflict"])("limits startup logs to the new ID (%s)", timeout, (scenario) => {
  const result = run(scenario);
  expect(result.status).toBe(125);
  expect(result.stderr).toContain("docker run failed (exit 125)");
  const bounded = result.calls.filter((call) => call.startsWith("-s KILL 5 docker "));
  expect(bounded).toHaveLength(scenario === "name" ? 0 : 2);
  expect(result.calls.filter((call) => call.startsWith("logs "))).toEqual(
    scenario === "name" ? [] : ["logs --tail 20 test-id"],
  );
});

it("does not accept a late healthy inspection", timeout, () => {
  expect(run("slow").status).toBe(1);
});

it.each(["compose.yaml", "NODE_BUILD_IMAGE", "NODE_WEB_IMAGE"])(
  "rejects a reader that prints the pin for %s before it fails",
  timeout,
  (key) => {
    writeFileSync(
      join(dir, "awk"),
      `#!/bin/bash
/usr/bin/awk "$@" || exit 1
if [[ "$*" == *"${key}"* ]]; then exit 42; fi
`,
      { mode: 0o755 },
    );
    const result = run("ok", "compose");
    expect(result.status).toBe(42);
    expect(result.pulls).toHaveLength(key === "compose.yaml" ? 0 : 1);
    expect(existsSync(join(dir, "env"))).toBe(false);
  },
);

it.each([
  ["compose.yaml", /image: .+/, "image: " + postgres.replace("postgres:", "node:")],
  ["compose.yaml", /image: .+/, "$&\n    $&"],
  ["compose.yaml", /image: .+/, "$& extra"],
  ["compose.yaml", /@sha256:.+/, ""],
  ["apps/web/Dockerfile", /ARG NODE_BUILD_IMAGE=.+/, "$& extra"],
  ["apps/web/Dockerfile", /FROM .+ AS web/, "$& extra"],
  ["apps/web/Dockerfile", / AS web/, " as web"],
  ["apps/web/Dockerfile", /ARG NODE_BUILD_IMAGE=.+/, "$&\n$&"],
  ["apps/web/Dockerfile", /ARG NODE_WEB_IMAGE=.+/, ""],
  ["apps/web/Dockerfile", /ARG NODE_WEB_IMAGE=.+/, "ARG NODE_WEB_IMAGE=" + postgres],
  ["apps/web/Dockerfile", /FROM .+ AS web/, "FROM ${NODE_BUILD_IMAGE} AS web"],
  ["apps/web/Dockerfile", /FROM .+ AS dependencies/, "$&\n$&"],
] as const)(
  "rejects an invalid or duplicate pin in %s (%s)",
  timeout,
  (file, pattern, replacement) => {
    const path = join(dir, file);
    writeFileSync(path, readFileSync(path, "utf8").replace(pattern, replacement));
    const result = run("ok", "compose");
    expect(result.status).not.toBe(0);
    // Duplicate entries must fail in the reader, before the image format check.
    if (replacement.includes("\n")) expect(result.stderr).not.toContain("Expected one pinned");
    expect(existsSync(join(dir, "env"))).toBe(false);
  },
);

it.each(["ok", "slim"])(
  "selects both pinned Compose bases with extra spaces (%s)",
  timeout,
  (scenario) => {
    const spaced = dockerfile.replaceAll(" AS ", "   AS  ");
    writeFileSync(join(dir, "apps/web/Dockerfile"), spaced);
    const result = run(scenario, "compose");
    expect(result.status).toBe(0);
    expect(result.pulls).toHaveLength(scenario === "ok" ? 3 : 4);
    expect(readFileSync(join(dir, "env"), "utf8")).toBe(
      `COMPOSE_FILE=compose.yaml:${dir}/temp/images.yaml\n`,
    );
    const { services } = parse(readFileSync(join(dir, "temp/images.yaml"), "utf8"));
    const web = scenario === "ok" ? onHub(slim) : slim;
    expect(services).toEqual({
      postgres: { image: hub, pull_policy: "never" },
      migrate: { build: { args: { NODE_BUILD_IMAGE: onHub(build) } } },
      web: { build: { args: { NODE_BUILD_IMAGE: onHub(build), NODE_WEB_IMAGE: web } } },
    });
    expect(readFileSync(join(dir, "apps/web/Dockerfile"), "utf8")).toBe(spaced);
  },
);
