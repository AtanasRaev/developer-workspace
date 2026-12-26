import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from "yaml";

const WORKFLOWS = join(import.meta.dirname, "..", "..", "..", "..", ".github", "workflows");
const ci = readFileSync(join(WORKFLOWS, "ci.yml"), "utf8");

/** Read both `key:` and `- key:` lines. */
function values(text: string, key: string): string[] {
  const pattern = new RegExp(String.raw`^[ \t]*(?:-[ \t]+)?${key}:[ \t]*(.*?)[ \t]*$`, "gm");
  return [...text.matchAll(pattern)].map((match) => match[1]!);
}

function checkActionPins(text: string, file = "workflow") {
  const doc = parseDocument(text);
  if (doc.errors.length) throw doc.errors[0];

  // Reject indirection before any key lookup, including the lookup for jobs.
  visit(doc, {
    Node(position, node) {
      if (isAlias(node) || node.anchor) {
        throw new Error(`YAML anchors and aliases are not allowed in ${file}`);
      }
      if (position === "key" && isScalar(node) && node.source === "<<") {
        throw new Error(`YAML merge keys are not allowed in ${file}`);
      }
    },
  });

  const jobs = doc.get("jobs", true);
  if (!isMap(jobs)) throw new Error("Expected a mapping of workflow jobs");

  const stepData = new Set(["env", "with"]);
  const jobData = new Set([...stepData, "outputs", "secrets", "strategy", "services"]);
  const references: string[] = [];
  for (const { value: job } of jobs.items) {
    if (!isMap(job)) throw new Error("Expected a workflow job mapping");
    const steps = job.get("steps", true);
    if (steps !== undefined) {
      if (!isSeq(steps)) throw new Error("Expected a sequence of workflow steps");
      if (!steps.items.every(isMap)) throw new Error("Expected a workflow step mapping");
    }

    // Visit the job and all nested step groups, including parallel and future containers.
    visit(job, {
      Pair(_, { key, value }, path) {
        if (!isScalar(key) || typeof key.value !== "string") return;
        // These mappings contain user-defined names, which can include "uses".
        const dataMappings = path.at(-1) === job ? jobData : stepData;
        if (isMap(value) && dataMappings.has(key.value)) return visit.SKIP;
        if (key.value !== "uses") return;
        if (!isScalar(value) || !value.range) throw new Error("Expected a scalar for uses");

        // The range includes quotes and the trailing comment on the same line.
        const [start, , end] = value.range;
        references.push(text.slice(start, end).trimEnd());
      },
    });
  }

  if (!references.length) throw new Error(`No action references found in ${file}`);
  const pin = /^(["']?)[\w-]+\/[\w.-]+@[0-9a-f]{40}\1 # v\d+\.\d+\.\d+$/;
  return { count: references.length, unpinned: references.filter((source) => !pin.test(source)) };
}

describe("workflow checks", () => {
  const ref = `actions/checkout@${"a".repeat(40)}`;

  function workflow(steps: string) {
    return `jobs:
  verify:
    steps:
      ${steps}`;
  }

  it.each(["uses", '"uses"'])("reports an unpinned list item with the key %s", (key) => {
    const text = workflow(`- name: Pinned
        uses: ${ref} # v6.0.0
      - ${key}: actions/checkout@v6`);
    expect(checkActionPins(text)).toEqual({ count: 2, unpinned: ["actions/checkout@v6"] });
  });

  it("reports an unpinned action in a parallel group after a pinned action", () => {
    const text = workflow(`- uses: ${ref} # v6.0.0
      - parallel:
          - name: Checkout
            uses: actions/checkout@v6
          - run: echo ok`);
    expect(checkActionPins(text)).toEqual({ count: 2, unpinned: ["actions/checkout@v6"] });
  });

  it("checks nested steps in unknown containers", () => {
    const text = workflow(`- uses: ${ref} # v6.0.0
      - group:
          services:
            children:
              - "uses": actions/checkout@v6`);
    expect(checkActionPins(text)).toEqual({ count: 2, unpinned: ["actions/checkout@v6"] });
  });

  it("counts a pinned parallel action without counting input or environment names", () => {
    const text = workflow(`- parallel:
          - uses: ${ref} # v6.0.0
            with:
              uses: input
            env:
              uses: variable
          - run: echo ok`);
    expect(checkActionPins(text)).toEqual({ count: 1, unpinned: [] });
  });

  it("ignores a job matrix variable named uses", () => {
    const text = `jobs:
  verify:
    strategy:
      matrix:
        uses: [one, two]
    steps:
      - uses: ${ref} # v6.0.0`;
    expect(checkActionPins(text)).toEqual({ count: 1, unpinned: [] });
  });

  it("rejects a workflow with no action references", () => {
    expect(() => checkActionPins(workflow("- run: echo ok"))).toThrow("No action references");
  });

  it("rejects an alias for the uses key", () => {
    const text = workflow(`- &key uses: ${ref} # v6.0.0
      - *key : actions/setup-node@v6`);
    expect(() => checkActionPins(text)).toThrow("YAML anchors and aliases");
  });

  it("rejects a merge key in a step", () => {
    const text = workflow(`- uses: ${ref} # v6.0.0
      - <<: { uses: actions/checkout@v6 }`);
    expect(() => checkActionPins(text)).toThrow("YAML merge keys");
  });

  it("checks job-level references to reusable workflows", () => {
    const action = "owner/repo/.github/workflows/test.yml@main";
    expect(checkActionPins(`jobs:\n  verify:\n    uses: ${action}`).unpinned).toEqual([action]);
  });

  it("ignores both forms of uses in a shell here-document", () => {
    const text = workflow(`- run: |
          cat <<'EOF'
          uses: actions/checkout@v6
          - uses: actions/checkout@v6
          EOF
      - uses: ${ref} # v6.0.0`);
    expect(checkActionPins(text)).toEqual({ count: 1, unpinned: [] });
  });

  it.each(["'", '"'])("checks action references in %s quotes", (quote) => {
    const unpinned = `${quote}actions/checkout@v6${quote}`;
    const text = workflow(`- uses: ${quote}${ref}${quote} # v6.0.0
      - uses: ${unpinned}`);
    expect(checkActionPins(text).unpinned).toEqual([unpinned]);
  });

  it.each([
    `./checkout@${"a".repeat(40)} # v6.0.0`,
    "docker://alpine:3",
    `actions/checkout@${"aB".repeat(20)} # v6.0.0`,
    ref,
    `"${ref} # v6.0.0"`,
  ])("rejects an invalid action pin: %s", (action) => {
    expect(checkActionPins(workflow(`- uses: ${action}`)).unpinned).toEqual([action]);
  });

  it("requires the version comment on the same line", () => {
    expect(checkActionPins(workflow(`- uses: ${ref}\n        # v6.0.0`)).unpinned).toEqual([ref]);
  });

  it("reads checkout settings on ordinary lines and list items", () => {
    const text = "fetch-depth: 0\n- fetch-depth: 1\n- persist-credentials: false";
    expect(values(text, "fetch-depth")).toEqual(["0", "1"]);
    expect(values(text, "persist-credentials")).toEqual(["false"]);
  });
});

describe("ci.yml", () => {
  it("checks out the full history, so the pull request migration check has the base commit", () => {
    // Regression (v0.0.7 review): `${{ github.event_name == 'pull_request' && 0 || 1 }}` is
    // always 1, because 0 is falsy in GitHub expressions. A depth-1 checkout of the merge commit
    // has no base commit, and `check-migrations.ts --base` stops with exit code 2.
    expect(values(ci, "fetch-depth")).toEqual(["0"]);
  });

  it("runs the migration check for pull requests and pushes against a base commit", () => {
    expect(ci).toContain("PR_BASE_SHA: ${{ github.event.pull_request.base.sha }}");
    expect(ci).toContain("BEFORE_SHA: ${{ github.event.before }}");
    expect(ci).toContain("git merge-base HEAD origin/main");
    expect(ci).toContain('db:check-migrations --base "${base}"');
    // The step has no `if:`. It runs for each event.
    const step = ci.slice(ci.indexOf("- name: Check the migrations against the base commit"));
    expect(step.slice(0, step.indexOf("run: |"))).not.toMatch(/^\s*if:/m);
  });

  it("runs the OpenAPI compatibility check for pull requests and pushes", () => {
    const step = ci
      .split("\n      - name: ")
      .find((text) => text.startsWith("Check the OpenAPI contract"));
    expect(step).toContain('base="${PR_BASE_SHA}"');
    expect(step).toContain('base="${BEFORE_SHA}"');
    expect(step).toContain("git merge-base HEAD origin/main");
    expect(step).toContain('node apps/web/scripts/check-openapi.ts --base "${base}"');
    expect(step?.slice(0, step.indexOf("run: |"))).not.toMatch(/^\s*if:/m);
  });

  it.each(["Check the migrations", "Check the OpenAPI contract"])(
    "%s uses the previous release tip for a push and the PR base for a pull request",
    (name) => {
      const step = ci.split("\n      - name: ").find((text) => text.startsWith(name));
      expect(step).toContain(`if [ "\${EVENT_NAME}" = "pull_request" ]; then
            base="\${PR_BASE_SHA}"
          elif [ "\${REF}" = "refs/heads/main" ] || [ "\${REF}" = "refs/heads/release/v1.0" ]; then
            base="\${BEFORE_SHA}"`);
    },
  );

  it("gives each commit on main its own concurrency group", () => {
    const groups = values(ci, "group");
    expect(groups).toHaveLength(1);
    const [group] = groups;
    expect(group).toContain("format('ci-main-{0}', github.sha)");
    expect(group).toContain("format('ci-{0}', github.ref)");
  });

  it("keeps the job name Verify for the deploy guard and the owner review", () => {
    expect(ci).toMatch(/^  verify:\n    name: Verify$/m);
  });

  it("runs the enabled billing browser test after the default E2E suite", () => {
    const steps = ci.split("\n      - name: ");
    const regular = steps.findIndex((step) => step.startsWith("E2E tests (after"));
    const billing = steps.findIndex((step) => step.startsWith("E2E billing controls"));
    expect(regular).toBeGreaterThanOrEqual(0);
    expect(billing).toBe(regular + 1);
    expect(steps[regular]).toContain('DEVWS_E2E_BILLING_ENABLED: "0"');
    expect(steps[billing]).toContain('DEVWS_E2E_BILLING_ENABLED: "1"');
    expect(steps[billing]).toContain("pnpm test:e2e billing.spec.ts");
    expect(steps[billing]).not.toMatch(/^\s*if:/m);
  });

  it("limits Verify to 45 minutes and installs only the Chromium headless shell with its dependencies", () => {
    const verify = parseDocument(ci).getIn(["jobs", "verify"], true);
    if (!isMap(verify)) throw new Error("Expected a Verify job mapping");
    expect(verify.get("timeout-minutes")).toBe(45);
    const steps = verify.get("steps", true);
    if (!isSeq(steps)) throw new Error("Expected a sequence of Verify steps");
    expect(steps.items.filter(isMap).map((step) => step.get("run"))).toContain(
      "pnpm --filter @devws/web exec playwright install --with-deps --only-shell chromium",
    );
  });
});

describe("all workflows", () => {
  const files = readdirSync(WORKFLOWS).filter((file) => /\.ya?ml$/.test(file));

  it.each(files)("%s has no `&& <falsy literal> ||` expression", (file) => {
    // `cond && 0 || x`, `cond && '' || x`, `cond && false || x` and `cond && null || x` always
    // give x in GitHub expressions.
    const code = readFileSync(join(WORKFLOWS, file), "utf8")
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    expect(code).not.toMatch(/&&\s*(0|''|""|false|null)\s*\|\|/);
  });

  it.each(files)("%s has top-level permissions contents: read", (file) => {
    const text = readFileSync(join(WORKFLOWS, file), "utf8");
    expect(text).toMatch(/^permissions:\n {2}contents: read\n/m);
  });

  it("pins each action to a full commit SHA across all workflows", () => {
    const counts: Record<string, number> = {};
    for (const file of files) {
      const text = readFileSync(join(WORKFLOWS, file), "utf8");
      const { count, unpinned } = checkActionPins(text, file);
      expect(unpinned, file).toEqual([]);
      counts[file] = count;
    }

    expect(counts, "Check each changed workflow and update its expected reference count").toEqual({
      "backup-production.yml": 3,
      "ci.yml": 4,
      "deploy-dev.yml": 2,
      "deploy-production.yml": 2,
      "merge-outbox.yml": 2,
    });
  });
});

describe("deploy-dev.yml", () => {
  const deploy = readFileSync(join(WORKFLOWS, "deploy-dev.yml"), "utf8");
  /** The YAML without comment lines. */
  const code = deploy
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  const at = (text: string) => {
    const index = code.indexOf(text);
    expect(index, `deploy-dev.yml contains ${text}`).toBeGreaterThanOrEqual(0);
    return index;
  };

  it("has only the manual trigger workflow_dispatch", () => {
    const on = /^on:\n((?: {2}.*\n|\n)*)/m.exec(code)?.[1]?.trim();
    expect(on).toBe("workflow_dispatch:");
    expect(code).not.toContain("workflow_run");
  });

  it("checks the generated URL for Vercel Authentication without the bypass header", () => {
    const step = code
      .split(/\n {6}- name: /)
      .find((text) => text.startsWith("Check Vercel Authentication on the generated URL"));
    expect(step).toContain("DEPLOYMENT_URL: ${{ steps.deploy.outputs.url }}");
    expect(step).toContain("if (await isVercelAuthChallenge(response, base.origin))");
    expect(step).toContain('credentials: "omit"');
    expect(step).toContain('redirect: "manual"');
    expect(step).not.toContain("DEVELOPMENT_ORIGIN");
    expect(step).not.toContain("secrets.");
    expect(step).not.toContain("BYPASS");
  });

  it.each([
    { name: "success", cliExit: 0, cliOutput: "https://fixture.vercel.app", expected: 0 },
    { name: "CLI failure", cliExit: 11, cliOutput: "https://fixture.vercel.app", expected: 11 },
    { name: "invalid CLI output", cliExit: 0, cliOutput: "no URL", expected: 1 },
  ])("removes deploy output on $name", { timeout: 30_000 }, ({ cliExit, cliOutput, expected }) => {
    const dir = mkdtempSync(join(tmpdir(), "devws-deploy-output-"));
    try {
      const deployStep = deploy
        .split(/\n {6}- name: /)
        .find((step) => step.startsWith("Deploy the prebuilt output"));
      const command = deployStep?.split("        run: |\n")[1];
      expect(command).toBeDefined();
      const scripts = join(dir, ".github", "scripts");
      mkdirSync(scripts, { recursive: true });
      writeFileSync(
        join(scripts, "vercel-cli.sh"),
        '#!/bin/bash\nprintf "%s\\n" "$CLI_OUTPUT" > "$VERCEL_STDOUT"\nexit "$CLI_EXIT"\n',
        { mode: 0o700 },
      );
      const result = spawnSync("bash", ["-c", command!], {
        cwd: dir,
        env: {
          NODE_ENV: "test",
          PATH: process.env.PATH,
          RUNNER_TEMP: dir,
          GITHUB_OUTPUT: join(dir, "github-output"),
          CLI_OUTPUT: cliOutput,
          CLI_EXIT: String(cliExit),
        },
        encoding: "utf8",
        timeout: 15_000,
      });

      expect(result.error).toBeUndefined();
      expect(result.status).toBe(expected);
      expect(readdirSync(dir).filter((name) => name.startsWith("deploy-stdout"))).toEqual([]);
      if (expected === 0) {
        expect(readFileSync(join(dir, "github-output"), "utf8")).toBe(
          "url=https://fixture.vercel.app\n",
        );
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses no GitHub environment", () => {
    expect(code).not.toMatch(/^\s*environment:/m);
  });

  it("serializes deployments and never cancels a running one", () => {
    expect(code).toMatch(
      /^concurrency:\n {2}group: deploy-development\n {2}cancel-in-progress: false\n/m,
    );
  });

  it("has minimal permissions", () => {
    expect(code).toMatch(/^permissions:\n {2}contents: read\n\n/m);
    expect(code).toMatch(/\n {4}permissions:\n {6}contents: read\n {6}actions: read\n {4}\S/);
    expect(code).not.toMatch(/:\s*write\b/);
    // No other permissions block (top level and one job).
    expect(code.match(/permissions:/g)).toHaveLength(2);
  });

  it("refuses another ref before the checkout and before any secret", () => {
    const refCheck = at(
      'if [ "${REF}" != "refs/heads/main" ] || [ "${REF_TYPE}" != "branch" ]; then',
    );
    expect(refCheck).toBeLessThan(at("uses: actions/checkout@"));
    expect(refCheck).toBeLessThan(at("secrets."));
    expect(code).toContain("REF: ${{ github.ref }}");
    expect(code).toContain("REF_TYPE: ${{ github.ref_type }}");
  });

  it("runs the full guard (tip of main and CI success) before any secret", () => {
    const guard = at("run: node apps/web/scripts/deploy-guard.ts all");
    expect(guard).toBeLessThan(at("secrets."));
    expect(code).toContain("DEPLOY_SHA: ${{ github.sha }}");
    expect(code).toContain("ref: ${{ github.sha }}");
  });

  it("checks the tip again right before the migration and right before the deployment", () => {
    const steps = code.split(/\n {6}- name: /);
    expect(steps.filter((step) => step.includes("deploy-guard.ts tip"))).toHaveLength(2);
    const before = (text: string) => {
      const index = steps.findIndex((step) => step.includes(text));
      expect(index, `step with ${text}`).toBeGreaterThan(0);
      return steps[index - 1]!;
    };
    expect(before("run: pnpm --filter @devws/web db:deploy")).toContain(
      "run: node apps/web/scripts/deploy-guard.ts tip",
    );
    expect(before("Deploy the prebuilt output")).toContain(
      "run: node apps/web/scripts/deploy-guard.ts tip",
    );
  });

  it("keeps the migration check, the redaction, the smoke tests and the protection check", () => {
    expect(at("db:check-migrations --database")).toBeLessThan(at("db:deploy"));
    expect(code).toContain(".github/scripts/vercel-cli.sh");
    expect(code).toContain("::add-mask::");
    expect(code).toContain("x-vercel-protection-bypass");
    expect(code).toContain("Check Vercel Authentication on the generated URL");
  });

  it("checks public health and app authentication on the stable origin", () => {
    expect(code).toContain(
      'options=(-H @"${headers}")\n            else\n              base="${DEVELOPMENT_ORIGIN}"',
    );
    expect(code).toContain("request origin /api/v1/health 200");
    expect(code).toContain("request origin /api/v1/ready 200");
    expect(code).toContain("request origin /api/v1/workspaces 401");
    expect(code).toContain('error?.code === "UNAUTHENTICATED" && data === undefined');
  });
});

describe("production workflows", () => {
  const deploy = readFileSync(join(WORKFLOWS, "deploy-production.yml"), "utf8");
  const backup = readFileSync(join(WORKFLOWS, "backup-production.yml"), "utf8");

  const workflow = parseDocument(deploy).toJS();
  const { validate, deploy: job } = workflow.jobs;
  const [first] = validate.steps;
  const release = "refs/heads/release/v1.0";
  const sha = "a".repeat(40);
  function dispatch(REF: string, REF_TYPE: string, REQUESTED_SHA: string, GITHUB_SHA = sha) {
    return spawnSync("bash", ["-ec", first.run], {
      encoding: "utf8",
      env: { NODE_ENV: "test", REF, REF_TYPE, REQUESTED_SHA, GITHUB_SHA },
    });
  }

  it("checks a required SHA before checkout, secrets and environment approval", () => {
    expect(workflow.on).toEqual({
      workflow_dispatch: {
        inputs: {
          commit_sha: {
            type: "string",
            required: true,
            description: expect.any(String),
          },
        },
      },
    });
    expect(workflow.concurrency.group).toBe("deploy-production");
    expect(validate.permissions).toEqual({});
    expect(validate.environment).toBeUndefined();
    expect(validate.steps).toHaveLength(1);
    expect(JSON.stringify([workflow.env, validate])).not.toContain("secrets.");
    expect(first.env).toEqual({
      REF: "${{ github.ref }}",
      REF_TYPE: "${{ github.ref_type }}",
      REQUESTED_SHA: "${{ inputs.commit_sha }}",
    });
    expect(first.run).not.toContain("${{");
    expect(job.needs).toBe("validate");
    expect(job.environment).toBe("production");
    expect(job.permissions).toEqual({
      contents: "read",
      actions: "read",
      "pull-requests": "read",
      statuses: "read",
    });
    expect(job.env.DEPLOY_SHA).toBe("${{ github.sha }}");
    expect(job.steps[0].uses).toMatch(/^actions\/checkout@/);
    expect(job.steps[0].with).toEqual({ ref: "${{ github.sha }}", "persist-credentials": false });
    expect(dispatch(release, "branch", sha).status).toBe(0);
  });

  it("blocks main with the owner message", () => {
    const result = dispatch("refs/heads/main", "branch", sha);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(
      "Production deployments of main are blocked until the owner approves the release.",
    );
  });
  it.each([
    ["refs/heads/topic", "branch"],
    ["refs/tags/release/v1.0", "tag"],
    [release, "tag"],
    ["refs/heads/release/v1.0.1", "branch"],
    ["refs/heads/release/v1.00", "branch"],
  ])("rejects dispatch on %s (%s)", (ref, type) => {
    expect(dispatch(ref!, type!, sha).status).toBe(1);
  });
  it.each([
    "",
    sha.slice(1),
    sha + "0",
    sha.toUpperCase(),
    "x".repeat(40),
    sha + "\n",
    "$(echo injected)",
  ])("rejects malformed SHA %# even if both values match", (input) => {
    expect(dispatch(release, "branch", input, input).status).toBe(1);
    expect(dispatch(release, "branch", input).status).toBe(1);
  });
  it("rejects a different valid SHA", () => {
    expect(dispatch(release, "branch", "b".repeat(40)).status).toBe(1);
  });

  it("guards the production migration and deployment with release CI, review and tip checks", () => {
    const commands = job.steps.map((step: { run?: string }) => step.run ?? "") as string[];
    const guard = "node apps/web/scripts/deploy-guard.ts ";
    expect(commands.filter((command) => command.includes("deploy-guard.ts"))).toEqual([
      guard + "production-all",
      guard + "production-tip",
      guard + "production-tip",
    ]);
    for (const step of ["db:deploy", "release-production.mts"]) {
      expect(commands[commands.findIndex((command) => command.includes(step)) - 1]).toBe(
        guard + "production-tip",
      );
    }
    expect(values(deploy, "environment")).toEqual(["production"]);
    expect(values(deploy, "VERCEL_CLI")).toEqual(
      values(readFileSync(join(WORKFLOWS, "deploy-dev.yml"), "utf8"), "VERCEL_CLI"),
    );
    expect(values(deploy, "cancel-in-progress")).toEqual(["false"]);
    expect(deploy).toMatch(
      /deploy-guard\.ts production-all[\s\S]*check-production-config\.mts[\s\S]*db:check-migrations --database[\s\S]*deploy-guard\.ts production-tip[\s\S]*db:deploy[\s\S]*deploy-guard\.ts production-tip[\s\S]*release-production\.mts/,
    );
  });

  it("stages a production deployment without assigning the domain", () => {
    const release = readFileSync(join(WORKFLOWS, "../scripts/release-production.mts"), "utf8");
    expect(release).toMatch(/"deploy",\s*"--prebuilt",\s*"--prod",\s*"--skip-domain"/);
  });

  it("installs the same verified age release for backups and CI", () => {
    for (const workflow of [backup, ci]) {
      const step = workflow
        .split("\n      - name: ")
        .find((text) => text.startsWith("Install age\n"));
      expect(values(step!, "run")).toEqual([".github/scripts/install-age.sh"]);
      expect(step).not.toContain("secrets.");
      expect(workflow).not.toMatch(/apt-get install .*\bage\b/);
    }
    const script = readFileSync(join(WORKFLOWS, "../scripts/install-age.sh"), "utf8");
    expect(script).toContain("set -euo pipefail");
    expect(script).toContain("version=v1.4.0");
    expect(script).toContain(
      "sha256=63d2f666efd5456eff86c956449ecb322f2b6eb6c5a5af4714ebb318650867cd",
    );
    expect(script).toContain(
      "https://github.com/FiloSottile/age/releases/download/${version}/age-${version}-linux-amd64.tar.gz",
    );
    expect(script).toMatch(
      /echo "\$\{sha256\}  age\.tar\.gz" \| sha256sum --check -\ntar -xzf age\.tar\.gz/,
    );
    expect(script).toContain('age/age" --version');
  });

  it("permits scheduled and manual backups on main and uploads only encrypted files", () => {
    expect(backup).toMatch(
      /^on:\n {2}schedule:\n {4}- cron: .+\n {2}workflow_dispatch:\n\npermissions:/m,
    );
    expect(values(backup, "environment")).toEqual(["production-backup"]);
    expect(backup).toContain("if: github.ref == 'refs/heads/main' && github.ref_type == 'branch'");
    expect(values(backup, "retention-days")).toEqual(["7"]);
    expect(
      backup
        .match(/^ {10}path: \|\n((?: {12}[^\n]+\n)+)/m)?.[1]
        ?.trim()
        .split(/\s*\n\s*/),
    ).toEqual([
      "${{ runner.temp }}/production-backup/database.dump.age",
      "${{ runner.temp }}/production-backup/manifest.json.age",
    ]);
    expect(backup).not.toContain("NEON_PRODUCTION_DIRECT_URL");
  });
});
