import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import { receiverSigningSecretVercelApi } from "../../scripts/runtime-credential-operator.ts";
import {
  handoffConfirmation,
  stagingConfirmation,
  stageWebhookSigningSecret,
} from "../../scripts/webhook-signing-secret-operator.ts";

const projectId = "prj_SyntheticReceiver";
const teamId = "team_SyntheticReceiver";
const name = "devws-webhook-development";
const domain = "receiver.example.invalid";
const key = "GITHUB_WEBHOOK_SECRET";
const token = randomBytes(24).toString("base64url");
const project = {
  id: projectId,
  name,
  accountId: teamId,
  rootDirectory: "apps/github-webhook",
  nodeVersion: "24.x",
};
const alias = { projectId, name: domain, verified: true };
const saved = { id: "env_created", key, type: "sensitive", target: ["production"], createdAt: 123 };

function fixture() {
  const events: string[] = [];
  const controller = new AbortController();
  const state = {
    project: { ...project },
    alias: { ...alias },
    rows: [] as unknown[],
    confirmationMismatch: false,
    listFailureAfterWrite: false,
    loseAcknowledgment: false,
    cancelAfterDispatch: false,
    mismatchReadBack: false,
  };
  const writes: unknown[] = [];
  const send = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    expect(url.origin).toBe("https://api.vercel.com");
    expect(init?.redirect).toBe("error");
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init?.headers).toMatchObject({ Authorization: "Bearer " + token });

    if (url.pathname === `/v9/projects/${projectId}`) {
      expect(url.searchParams.get("slug")).toBe("nasko5");
      return Response.json(state.project);
    }
    expect(url.searchParams.get("teamId")).toBe(teamId);
    if (url.pathname === `/v9/projects/${projectId}/domains/${domain}`) {
      return Response.json(state.alias);
    }
    expect(url.pathname).toBe(`/v10/projects/${projectId}/env`);
    if (init?.method === "POST") {
      expect(url.searchParams.get("upsert")).not.toBe("true");
      const body = JSON.parse(String(init.body));
      writes.push(body);
      events.push("write");
      state.rows.push(state.mismatchReadBack ? { ...saved, id: "env_wrong" } : saved);
      if (state.loseAcknowledgment) throw new Error(body.value);
      if (state.cancelAfterDispatch) controller.abort();
      return Response.json(
        {
          created: { ...saved, ...(state.confirmationMismatch ? { key: "unexpected" } : {}) },
          failed: [],
        },
        { status: 201 },
      );
    }
    expect(init?.method).toBe("GET");
    expect(url.searchParams.get("decrypt")).toBe("false");
    if (writes.length) {
      events.push("read back");
      if (state.listFailureAfterWrite) throw new Error(token);
    }
    return Response.json({ envs: state.rows, hiddenProductionEnvCount: 0 });
  });
  const terminal = {
    confirm: vi.fn(async () => stagingConfirmation),
    show: vi.fn<(secret: string) => void>(() => {
      events.push("private display");
    }),
    acknowledge: vi.fn(async () => handoffConfirmation),
    signal: controller.signal,
  };
  const run = () =>
    stageWebhookSigningSecret(
      receiverSigningSecretVercelApi({ projectId, teamId, hostname: domain, token }, send),
      terminal,
    );
  return { state, writes, terminal, events, run, controller };
}

test("creates one pinned Production Sensitive setting and displays the same value only after read-back", async () => {
  const f = fixture();
  expect(await f.run()).toBe("staged_and_received");
  expect(f.writes).toEqual([
    { key, value: expect.stringMatching(/^[\w-]{43}$/), type: "sensitive", target: ["production"] },
  ]);
  expect(f.terminal.show).toHaveBeenCalledExactlyOnceWith((f.writes[0] as { value: string }).value);
  expect(f.events).toEqual(["write", "read back", "private display"]);
});

test.each([
  [
    "project ID",
    (f: ReturnType<typeof fixture>) => {
      f.state.project.id = "prj_wrong";
    },
  ],
  [
    "team ID",
    (f: ReturnType<typeof fixture>) => {
      f.state.project.accountId = "team_wrong";
    },
  ],
  [
    "root",
    (f: ReturnType<typeof fixture>) => {
      f.state.project.rootDirectory = "apps/web";
    },
  ],
  [
    "domain",
    (f: ReturnType<typeof fixture>) => {
      f.state.alias.name = "other.vercel.app";
    },
  ],
  [
    "setting in another scope",
    (f: ReturnType<typeof fixture>) => {
      f.state.rows.push({ ...saved, target: ["preview"] });
    },
  ],
])("refuses an unexpected %s before the confirmation prompt", async (_case, change) => {
  const f = fixture();
  change(f);
  expect(await f.run()).toBe("preflight_failed");
  expect(f.terminal.confirm).not.toHaveBeenCalled();
  expect(f.writes).toHaveLength(0);
});

test("rechecks absence after the owner confirms", async () => {
  const f = fixture();
  f.terminal.confirm.mockImplementation(async () => {
    f.state.rows.push(saved);
    return stagingConfirmation;
  });
  expect(await f.run()).toBe("preflight_failed");
  expect(f.writes).toHaveLength(0);
});

test("cancellation during the private confirmation prompt sends no write or display", async () => {
  const f = fixture();
  f.terminal.confirm.mockRejectedValueOnce(new Error(token));
  expect(await f.run()).toBe("cancelled");
  expect(f.writes).toHaveLength(0);
  expect(f.terminal.show).not.toHaveBeenCalled();
});

test.each([
  "loseAcknowledgment",
  "confirmationMismatch",
  "listFailureAfterWrite",
  "mismatchReadBack",
] as const)("holds with no secret display or repeated write on %s", async (failure) => {
  const f = fixture();
  f.state[failure] = true;
  expect(await f.run()).toBe("write_unconfirmed");
  expect(f.writes).toHaveLength(1);
  expect(f.terminal.show).not.toHaveBeenCalled();
  expect(await f.run()).toBe("preflight_failed");
  expect(f.writes).toHaveLength(1);
});

test("cancellation after dispatch finishes metadata verification without displaying the secret", async () => {
  const f = fixture();
  f.state.cancelAfterDispatch = true;
  expect(await f.run()).toBe("handoff_unconfirmed");
  expect(f.events).toEqual(["write", "read back"]);
});

test.each(["display", "acknowledgment"] as const)("holds if private %s fails", async (failure) => {
  const f = fixture();
  if (failure === "display") {
    f.terminal.show.mockImplementation((secret) => {
      throw new Error(secret);
    });
  } else {
    f.terminal.acknowledge.mockRejectedValueOnce(new Error(token));
  }
  expect(await f.run()).toBe("handoff_unconfirmed");
  expect(f.writes).toHaveLength(1);
  expect(await f.run()).toBe("preflight_failed");
  expect(f.writes).toHaveLength(1);
});

test(
  "the CLI rejects redirected input and provides only a fixed diagnostic",
  { timeout: 30_000 },
  () => {
    const script = fileURLToPath(
      new URL("../../scripts/webhook-signing-secret-operator.ts", import.meta.url),
    );
    const result = spawnSync(process.execPath, ["--disable-sigusr1", script], {
      input: token + "\n",
      encoding: "utf8",
      timeout: 15_000,
      env: { PATH: process.env.PATH, NODE_ENV: "test" },
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("webhook_signing_secret: operator_stopped_check_state\n");
  },
);
