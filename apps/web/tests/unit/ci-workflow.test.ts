import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isAlias, isMap, isScalar, isSeq, parseDocument, visit } from "yaml";
import { nextConfig } from "../../next.config";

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
  const workflow = parseDocument(ci);
  const job = (name: string) => workflow.getIn(["jobs", name], true);
  const firstPushGuard =
    "github.event_name == 'pull_request' || github.event.before != '0000000000000000000000000000000000000000'";

  it("checks out the full history for the diff, base checks and historical tests", () => {
    // A literal zero prevents the depth-1 checkout regression from v0.0.7.
    for (const name of ["changes", "fast"]) {
      expect(workflow.getIn(["jobs", name, "steps", 0, "with", "fetch-depth"])).toBe(0);
    }
    for (const name of ["fast", "integration", "e2e", "compose-smoke"]) {
      expect(workflow.getIn(["jobs", name, "steps", 0, "with", "ref"])).toBe(
        "${{ github.event.pull_request.head.sha || github.sha }}",
      );
    }
    expect(values(ci, "persist-credentials")).toEqual(Array(5).fill("false"));
  });

  it("checks the PR head against its merge base and a main push against its previous tip", () => {
    const range = ci.split("id: range")[1]!.split("\n      - name: ")[0]!;
    expect(range).toContain("PR_BASE_SHA: ${{ github.event.pull_request.base.sha }}");
    expect(range).toContain("PR_HEAD_SHA: ${{ github.event.pull_request.head.sha }}");
    expect(range).toContain("BEFORE_SHA: ${{ github.event.before }}");
    expect(range).toContain('test "$head" = "$PR_HEAD_SHA"');
    expect(range).toContain('base="$(git merge-base "$PR_BASE_SHA" "$head")"');
    expect(range).toContain('base="$BEFORE_SHA"');
    expect(range).toContain('echo "base=$base" >> "$GITHUB_OUTPUT"');
    expect(range).toContain('node .github/scripts/scan-secrets.mjs "$base" "$head"');
  });

  it.each([
    ["Check the migrations", 'pnpm --filter @devws/web db:check-migrations --base "$BASE"'],
    ["Check the OpenAPI contract", 'node apps/web/scripts/check-openapi.ts --base "$BASE"'],
  ])("runs %s for every PR and every push with a previous tip", (name, command) => {
    const step = ci.split("\n      - name: ").find((text) => text.startsWith(name));
    expect(step).toContain(`if: ${firstPushGuard}`);
    expect(step).toContain("BASE: ${{ steps.range.outputs.base }}");
    expect(step).toContain(`run: ${command}`);
  });

  it("runs once per PR update and gives each main push its own concurrency group", () => {
    expect(workflow.toJS().on).toEqual({ push: { branches: ["main"] }, pull_request: null });
    expect(values(ci, "group")).toEqual([
      "${{ github.event_name == 'push' && format('ci-main-{0}-{1}', github.sha, github.run_id) || format('ci-{0}', github.ref) }}",
    ]);
    expect(values(ci, "cancel-in-progress")).toEqual([
      "${{ github.event_name == 'pull_request' }}",
    ]);
  });

  it("keeps the job name Verify for the deploy guard and the owner review", () => {
    expect(ci).toMatch(/^  verify:\n    name: Verify$/m);
    expect(workflow.getIn(["jobs", "verify", "if"])).toBe("always()");
    expect(workflow.toJS().jobs.verify.needs).toEqual([
      "changes",
      "fast",
      "integration",
      "e2e",
      "compose-smoke",
    ]);
  });

  const guide = "docs/getting-started.md";

  it("checks the documentation inputs to Next.js and Docker against the full-run list", () => {
    const traced = Object.values(nextConfig.outputFileTracingIncludes ?? {}).flat();
    expect(traced).toEqual([`../../${guide}`]);

    const dockerfile = readFileSync(new URL("../../Dockerfile", import.meta.url), "utf8");
    const copies = dockerfile
      .split("\n")
      .filter((line) => /^\s*COPY\s.*(?:\bdocs\b|\.md\b)/i.test(line));
    expect(copies).toEqual([`COPY ${guide} docs/`]);
  });

  it(
    "requires a nonempty docs-only PR diff and checks both names of a rename",
    { timeout: 30_000 },
    () => {
      const dir = mkdtempSync(join(tmpdir(), "devws-ci-paths-"));
      const git = (...args: string[]) =>
        execFileSync(
          "git",
          [
            "-c",
            "user.name=CI",
            "-c",
            "user.email=ci@example.com",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "core.hooksPath=/dev/null",
            ...args,
          ],
          { cwd: dir, encoding: "utf8" },
        ).trim();
      try {
        git("init", "--quiet");
        mkdirSync(join(dir, "docs"));
        writeFileSync(join(dir, "app.ts"), "app");
        writeFileSync(join(dir, "docs", "old"), "old");
        git("add", ".");
        git("commit", "-qm", "base");
        const base = git("rev-parse", "HEAD");
        const check = (head: string, from = base) =>
          execFileSync(process.execPath, [join(WORKFLOWS, "../scripts/docs-only.mjs")], {
            cwd: dir,
            encoding: "utf8",
            stdio: "pipe",
            env: { ...process.env, PR_BASE_SHA: from, PR_HEAD_SHA: head },
          }).trim();
        const commit = (parent = base) =>
          git("commit-tree", git("write-tree"), "-p", parent, "-m", "change");
        const changed = () => {
          git("add", ".");
          return check(commit());
        };
        expect(check(base)).toBe("docs_only=false");
        expect(check("0".repeat(40))).toBe("docs_only=false");
        git("mv", "docs/old", guide);
        const withGuide = commit();
        expect(check(withGuide)).toBe("docs_only=false");
        writeFileSync(join(dir, guide), "edited");
        git("add", guide);
        expect(check(commit(withGuide), withGuide)).toBe("docs_only=false");
        git("rm", "-qf", guide);
        expect(check(commit(withGuide), withGuide)).toBe("docs_only=false");
        git("restore", "--source=HEAD", "--staged", "--worktree", "docs");
        expect(check(commit(withGuide), withGuide)).toBe("docs_only=false");

        for (const [mode, object] of [
          ["120000", git("rev-parse", "HEAD:app.ts")],
          ["160000", base],
        ] as const) {
          git("update-index", "--add", "--cacheinfo", mode, object, "docs/link");
          const withLink = commit();
          expect(check(withLink)).toBe("docs_only=false");
          git("update-index", "--force-remove", "docs/link");
          expect(check(commit(withLink), withLink)).toBe("docs_only=false");
        }
        writeFileSync(join(dir, "README.md"), "root");
        writeFileSync(join(dir, "docs", "one\ntwo"), "docs");
        expect(changed()).toBe("docs_only=true");
        git("mv", "app.ts", "docs/app.ts");
        expect(changed()).toBe("docs_only=false");
        git("mv", "docs/app.ts", "app.ts");
        git("mv", "docs/old", "outside");
        expect(changed()).toBe("docs_only=false");
        git("mv", "outside", "docs/old");
        mkdirSync(join(dir, "src"));
        writeFileSync(join(dir, "src", "README.md"), "nested");
        expect(changed()).toBe("docs_only=false");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("reports docs_only=false for a push", { timeout: 30_000 }, () => {
    const changes = workflow.toJS().jobs.changes;
    expect(changes.outputs).toEqual({ docs_only: "${{ steps.diff.outputs.docs_only }}" });
    const step = changes.steps[1];
    expect(step.id).toBe("diff");
    const dir = mkdtempSync(join(tmpdir(), "devws-ci-push-"));
    try {
      const output = join(dir, "output");
      execFileSync("bash", ["-ec", step.run], {
        cwd: dir,
        env: { NODE_ENV: "test", GITHUB_EVENT_NAME: "push", GITHUB_OUTPUT: output },
      });
      expect(readFileSync(output, "utf8")).toBe("docs_only=false\n");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reports only the current shard after its tests pass", { timeout: 30_000 }, () => {
    const integration = workflow.toJS().jobs.integration;
    const step = integration.steps.at(-1);
    expect(step.id).toBe("tests");
    expect(step.env.SHARD).toBe("${{ matrix.shard }}");
    const dir = mkdtempSync(join(tmpdir(), "devws-ci-shard-"));
    try {
      const output = join(dir, "output");
      for (const shard of [1, 2, 3, 4]) {
        expect(integration.outputs[`shard_${shard}`]).toBe(
          `\${{ steps.tests.outputs.shard_${shard} }}`,
        );
        for (const status of [0, 1]) {
          writeFileSync(output, "");
          const result = spawnSync("bash", ["-ec", `pnpm() { return ${status}; }\n${step.run}`], {
            cwd: dir,
            env: { NODE_ENV: "test", SHARD: String(shard), GITHUB_OUTPUT: output },
          });
          expect(result.status).toBe(status);
          expect(readFileSync(output, "utf8")).toBe(status === 0 ? `shard_${shard}=success\n` : "");
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each(["integration", "e2e"])(
    "covers each %s file once with the real test lists",
    { timeout: 30_000 },
    (kind) => {
      const browser = kind === "e2e";
      const cwd = join(WORKFLOWS, "../../apps/web");
      const env = {
        ...process.env,
        // Playwright validates the URL on --list. This command makes no connection.
        TEST_DATABASE_URL:
          process.env.TEST_DATABASE_URL ?? workflow.toJS().jobs.e2e.env.TEST_DATABASE_URL,
        DEVWS_E2E_BILLING_ENABLED: "0",
      };
      const list = (command: string, args: string[]) =>
        JSON.parse(execFileSync(command, args, { cwd, env, encoding: "utf8" }));
      const report = browser
        ? list("playwright", ["test", "--list", "--reporter=json"]).suites
        : list("vitest", ["list", "--project", "integration", "--filesOnly", "--json"]);
      const expected = report.map(({ file }: { file: string }) => file).sort();
      const shards = list("node", ["../../.github/scripts/integration-shard.mjs", "--list", kind]);
      expect(shards).toHaveLength(browser ? 5 : 4);
      const files = shards.flatMap(({ files }: { files: string[] }) => files);
      expect(new Set(files).size).toBe(files.length);
      expect(files.sort()).toEqual(expected);
    },
  );

  it("reads each Verify input from its own dependency", () => {
    expect(workflow.toJS().jobs.verify.steps[0].env).toEqual({
      CHANGES: "${{ needs.changes.result }}",
      DOCS_ONLY: "${{ needs.changes.outputs.docs_only }}",
      FAST: "${{ needs.fast.result }}",
      INTEGRATION: "${{ needs.integration.result }}",
      SHARD_1: "${{ needs.integration.outputs.shard_1 }}",
      SHARD_2: "${{ needs.integration.outputs.shard_2 }}",
      SHARD_3: "${{ needs.integration.outputs.shard_3 }}",
      SHARD_4: "${{ needs.integration.outputs.shard_4 }}",
      E2E: "${{ needs.e2e.result }}",
      E2E_1: "${{ needs.e2e.outputs.shard_1 }}",
      E2E_2: "${{ needs.e2e.outputs.shard_2 }}",
      E2E_3: "${{ needs.e2e.outputs.shard_3 }}",
      E2E_4: "${{ needs.e2e.outputs.shard_4 }}",
      E2E_5: "${{ needs.e2e.outputs.shard_5 }}",
      COMPOSE: "${{ needs.compose-smoke.result }}",
    });
  });

  it("requires the matrix result and every expected shard output", { timeout: 30_000 }, () => {
    const script = workflow.getIn(["jobs", "verify", "steps", 0, "run"]);
    if (typeof script !== "string") throw new Error("Missing Verify script");
    const results = {
      CHANGES: "success",
      FAST: "success",
      INTEGRATION: "success",
      E2E: "success",
      COMPOSE: "success",
    };
    const shards = {
      SHARD_1: "success",
      SHARD_2: "success",
      SHARD_3: "success",
      SHARD_4: "success",
      E2E_1: "success",
      E2E_2: "success",
      E2E_3: "success",
      E2E_4: "success",
      E2E_5: "success",
    };
    const check = (env: Record<string, string>) =>
      spawnSync("bash", ["-c", script], {
        env: {
          NODE_ENV: "test",
          GITHUB_EVENT_NAME: "pull_request",
          DOCS_ONLY: "false",
          ...results,
          ...shards,
          ...env,
        },
      }).status;
    expect(check({})).toBe(0);
    for (const key of Object.keys(results)) {
      for (const result of ["failure", "cancelled", "skipped", ""]) {
        expect(check({ [key]: result })).toBe(1);
      }
    }
    const docs = {
      DOCS_ONLY: "true",
      INTEGRATION: "skipped",
      E2E: "skipped",
      COMPOSE: "skipped",
      SHARD_1: "",
      SHARD_2: "",
      SHARD_3: "",
      SHARD_4: "",
      E2E_1: "",
      E2E_2: "",
      E2E_3: "",
      E2E_4: "",
      E2E_5: "",
    };
    for (const key of Object.keys(shards)) {
      expect(check({ [key]: "" })).toBe(1);
      expect(check({ [key]: "failure" })).toBe(1);
      expect(check({ [key]: "cancelled" })).toBe(1);
      expect(check({ [key]: "skipped" })).toBe(1);
      expect(check({ ...docs, [key]: "success" })).toBe(1);
    }
    expect(check(docs)).toBe(0);
    expect(check({ ...docs, GITHUB_EVENT_NAME: "push" })).toBe(1);
    expect(check({ ...docs, FAST: "skipped" })).toBe(1);
    expect(check({ ...docs, E2E: "failure" })).toBe(1);
  });

  it("starts a guarded database before migrations in all integration and E2E shards", () => {
    expect(workflow.toJS().jobs.integration.strategy).toEqual({
      "fail-fast": false,
      matrix: { shard: [1, 2, 3, 4] },
    });
    expect(workflow.toJS().jobs.e2e.strategy).toEqual({
      "fail-fast": false,
      matrix: { shard: [1, 2, 3, 4, 5] },
    });
    for (const name of ["integration", "e2e"]) {
      const suite = job(name);
      if (!isMap(suite)) throw new Error("Expected a test job");
      expect(suite.get("runs-on")).toBe("ubuntu-24.04");
      expect(suite.has("services")).toBe(false);
      expect(suite.getIn(["env", "TEST_DATABASE_URL"])).toMatch(/_test$/);
      expect(suite.get("timeout-minutes")).toBe(45);
      const steps = suite.get("steps", true);
      if (!isSeq(steps)) throw new Error("Expected test steps");
      const commands = steps.items.filter(isMap).map((step) => step.get("run"));
      const start = commands.indexOf(".github/scripts/ci-images.sh postgres");
      expect(start).toBeGreaterThan(0);
      expect(steps.getIn([start, "env", "POSTGRES_PASSWORD"])).toBe(
        new URL(String(suite.getIn(["env", "TEST_DATABASE_URL"]))).password,
      );
      expect(commands[start + 1]).toBe("pnpm --filter @devws/web db:test:deploy");
      expect(steps.getIn([start, "if"])).toBeUndefined();
      expect(steps.getIn([start + 1, "if"])).toBeUndefined();
      const testStep = name === "e2e" ? "E2E tests" : "Run the integration shard";
      const index = steps.items.findIndex(
        (step) => isMap(step) && String(step.get("name")).startsWith(testStep),
      );
      expect(start + 1).toBeLessThan(index);
    }
  });

  it("reads captured mail for the port in the container authentication URL", () => {
    expect(ci).toContain("new URL(process.env.BETTER_AUTH_URL)");
    expect(ci).toContain("/tmp/devws-mail-${process.getuid()}-${port}/verify-${key}");
  });

  it("selects the Compose images before the first build", () => {
    const steps = workflow.getIn(["jobs", "compose-smoke", "steps"], true);
    if (!isSeq(steps)) throw new Error("Expected Compose steps");
    const commands = steps.items.filter(isMap).map((step) => step.get("run"));
    expect(commands[1]).toBe(".github/scripts/ci-images.sh compose");
    expect(commands[2]).toMatch(/^docker compose build /);
  });

  it(
    "runs billing once and reports each E2E shard only after its tests pass",
    { timeout: 30_000 },
    () => {
      const steps = ci.split("\n      - name: ");
      const regular = steps.findIndex((step) => step.startsWith("E2E tests (after"));
      const billing = steps.findIndex((step) => step.startsWith("E2E billing controls"));
      expect(regular).toBeGreaterThanOrEqual(0);
      expect(billing).toBe(regular + 1);
      expect(steps[regular]).toContain('DEVWS_E2E_BILLING_ENABLED: "0"');
      expect(steps[billing]).toContain('DEVWS_E2E_BILLING_ENABLED: "1"');
      expect(steps[billing]).toContain("pnpm test:e2e billing.spec.ts");
      const e2e = workflow.toJS().jobs.e2e;
      expect(e2e.name).toBe("E2E ${{ matrix.shard }}/5");
      expect(
        e2e.steps.filter(
          (step: { env?: { DEVWS_E2E_BILLING_ENABLED?: string } }) =>
            step.env?.DEVWS_E2E_BILLING_ENABLED === "1",
        ),
      ).toHaveLength(1);
      const run = e2e.steps.find((step: { name: string }) =>
        step.name.startsWith("E2E tests (after"),
      );
      expect(e2e["continue-on-error"]).toBeUndefined();
      expect(e2e.steps.filter((step: { id?: string }) => step.id === "tests")).toHaveLength(1);
      const enabled = e2e.steps[e2e.steps.indexOf(run) + 1];
      const output = e2e.steps[e2e.steps.indexOf(run) + 2];
      expect(run.if).toBeUndefined();
      expect(run.env.SHARD).toBe("${{ matrix.shard }}");
      expect(run.run).toBe(
        'node apps/web/scripts/with-font-fixture.ts pnpm --filter @devws/web exec node ../../.github/scripts/integration-shard.mjs "$SHARD" e2e',
      );
      expect(enabled.if).toBe("matrix.shard == 1");
      expect(enabled.run).toBe(
        "node apps/web/scripts/with-font-fixture.ts pnpm test:e2e billing.spec.ts",
      );
      expect(output.id).toBe("tests");
      expect(e2e.steps.indexOf(output)).toBe(e2e.steps.length - 2);
      expect(output.if).toBeUndefined();
      expect(output.env.SHARD).toBe("${{ matrix.shard }}");
      for (const step of [run, enabled, output]) expect(step["continue-on-error"]).toBeUndefined();
      expect(e2e.steps.at(-1).with.name).toBe("playwright-results-${{ matrix.shard }}");
      const dir = mkdtempSync(join(tmpdir(), "devws-ci-e2e-"));
      try {
        for (const shard of [1, 2, 3, 4, 5]) {
          expect(e2e.outputs[`shard_${shard}`]).toBe(`\${{ steps.tests.outputs.shard_${shard} }}`);
          const file = join(dir, String(shard));
          const result = spawnSync("bash", ["-ec", output.run], {
            env: { NODE_ENV: "test", SHARD: String(shard), GITHUB_OUTPUT: file },
          });
          expect(result.status).toBe(0);
          expect(readFileSync(file, "utf8")).toBe(`shard_${shard}=success\n`);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("limits E2E to 45 minutes and installs only the Chromium headless shell with its dependencies", () => {
    const e2e = job("e2e");
    if (!isMap(e2e)) throw new Error("Expected an E2E job mapping");
    expect(e2e.get("timeout-minutes")).toBe(45);
    const steps = e2e.get("steps", true);
    if (!isSeq(steps)) throw new Error("Expected a sequence of E2E steps");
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
      "ci.yml": 9,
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
