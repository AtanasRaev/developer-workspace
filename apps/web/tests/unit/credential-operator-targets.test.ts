import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const cwd = fileURLToPath(new URL("../../", import.meta.url));
const env = {
  PATH: process.env.PATH,
  TEST_NODE: process.execPath,
  WEBHOOK_DEVELOPMENT_DB_HOST: "ep-synthetic.foo.aws.neon.tech",
  WEBHOOK_NEON_PROJECT_ID: "synthetic-project",
  WEBHOOK_NEON_BRANCH_ID: "br-synthetic-branch",
  WEBHOOK_VERCEL_TEAM_ID: "team_SyntheticOperator",
  WEBHOOK_APP_VERCEL_PROJECT_ID: "prj_SyntheticOperator",
  WEBHOOK_APP_VERCEL_HOST: "app.example.test",
  WEBHOOK_RECEIVER_VERCEL_PROJECT_ID: "prj_SyntheticReceiver",
  WEBHOOK_RECEIVER_VERCEL_HOST: "receiver.example.test",
};

const badHosts = [
  `ep-${"a".repeat(61)}.foo.aws.neon.tech`,
  "ep-bad-.foo.aws.neon.tech",
  `ep-test.${Array<string>(4).fill("a".repeat(63)).join(".")}.neon.tech`,
];
const badVercelHosts = [
  `${"a".repeat(64)}.example.test`,
  "bad-.example.test",
  `${Array<string>(4).fill("a".repeat(63)).join(".")}.test`,
];

const runtime = "runtime_credential";
const receiver = "receiver_credential";
const signing = "webhook_signing_secret";

const commands = {
  [runtime]: "scripts/runtime-credential-operator.ts",
  [receiver]: "scripts/runtime-credential-operator.ts --receiver",
  [signing]: "scripts/webhook-signing-secret-operator.ts",
};

function expectRejection(operator: keyof typeof commands, key: keyof typeof env, value?: string) {
  // Use a PTY so the operators get past their terminal checks. Do not supply any secret input.
  const result = spawnSync(
    "script",
    ["-qefc", `exec "$TEST_NODE" --disable-sigusr1 ${commands[operator]}`, "/dev/null"],
    { cwd, env: { ...env, [key]: value, NODE_ENV: "test" }, encoding: "utf8", timeout: 15_000 },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stderr).toBe("");
  expect(result.stdout.trim()).toBe(`${operator}: operator_stopped_check_state`);
}

for (const operator of [runtime, receiver] as const) {
  it.each(badHosts)(
    `${operator} rejects the invalid direct hostname %s before prompting`,
    { timeout: 30_000 },
    (host) => {
      expectRejection(operator, "WEBHOOK_DEVELOPMENT_DB_HOST", host);
    },
  );

  it.each(["WEBHOOK_NEON_PROJECT_ID", "WEBHOOK_NEON_BRANCH_ID"] as const)(
    `${operator} rejects a missing %s before prompting`,
    { timeout: 30_000 },
    (key) => expectRejection(operator, key),
  );
}

it(
  "rejects a derived pooler hostname with a label longer than 63 characters",
  { timeout: 30_000 },
  () => {
    expectRejection(
      runtime,
      "WEBHOOK_DEVELOPMENT_DB_HOST",
      `ep-${"a".repeat(60)}.foo.aws.neon.tech`,
    );
  },
);

for (const operator of [runtime, receiver, signing] as const) {
  it.each(badVercelHosts)(
    `${operator} rejects the invalid Vercel hostname %s before prompting`,
    { timeout: 30_000 },
    (host) => {
      const key = operator === runtime ? "WEBHOOK_APP_VERCEL_HOST" : "WEBHOOK_RECEIVER_VERCEL_HOST";
      expectRejection(operator, key, host);
    },
  );
}
