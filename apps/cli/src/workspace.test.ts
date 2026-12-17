import { execFileSync, spawn } from "node:child_process";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import type { CredentialPurpose, CredentialStore } from "./credential-store.ts";
import { CliError } from "./error.ts";
import { openGitWorktree } from "./git.ts";
import type { Target } from "./state.ts";
import { runWorkspace } from "./workspace.ts";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const projectId = "22222222-2222-4222-8222-222222222222";
const syntheticToken = ["dwst", workspaceId, "A".repeat(43)].join("_");
const resource = `/api/v1/workspaces/${workspaceId}/timer`;
const syntheticTaskToken = ["dwsq", workspaceId, "B".repeat(43)].join("_");
const taskResource = `/api/v1/workspaces/${workspaceId}/projects/${projectId}/tasks`;
const task = {
  id: "abcdef00-2222-4222-8222-222222222222",
  title: "Prüfen",
  type: "BUG",
  priority: "HIGH",
  status: "IN_PROGRESS",
};

function git(cwd: string, ...args: string[]) {
  return execFileSync("git", args, {
    cwd,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function commit(cwd: string) {
  git(
    cwd,
    "-c",
    "user.name=CLI Test",
    "-c",
    "user.email=cli@example.invalid",
    "commit",
    "--allow-empty",
    "-m",
    "fixture",
  );
}

async function fixture(t: TestContext) {
  const temp = await mkdtemp(join(tmpdir(), "devws-cli-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = join(temp, "project dir ü");
  const configRoot = join(temp, "config");
  const cwd = join(root, "nested");
  await mkdir(cwd, { recursive: true });
  git(root, "init", "-b", "first-brånch");
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_CONFIG_HOME: configRoot,
    LOCALAPPDATA: configRoot,
  };
  const stdout: string[] = [];
  const opts = {
    cwd,
    env,
    allowLoopback: true,
    readToken: async () => syntheticToken,
    output: (message: string) => stdout.push(message),
  };
  return { temp, root, cwd, configRoot, env, stdout, opts };
}

function json(response: ServerResponse, data: unknown, status = 200) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(data));
}

type Request = { method?: string; url?: string; auth?: string; body: string };

async function listen(
  t: TestContext,
  handle: (request: Request, response: ServerResponse) => void,
) {
  const requests: Request[] = [];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    let body = "";
    for await (const chunk of req as AsyncIterable<Buffer>) body += chunk.toString("utf8");
    const request = { method: req.method, url: req.url, auth: req.headers.authorization, body };
    requests.push(request);
    handle(request, res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { origin: `http://127.0.0.1:${address.port}`, requests };
}

function setup(origin: string, project = projectId) {
  return ["setup", "--server", origin, "--workspace", workspaceId, "--project", project];
}

function memoryCredentials() {
  const credentials = new Map<string, string>();
  const operations: string[] = [];
  function key(target: Target, purpose: CredentialPurpose) {
    return JSON.stringify([target.server, target.workspace, target.project, purpose]);
  }
  const store: CredentialStore = {
    async save(target, purpose, token) {
      operations.push(`save:${purpose}`);
      credentials.set(key(target, purpose), token);
    },
    async read(target, purpose) {
      operations.push(`read:${purpose}`);
      const credential = credentials.get(key(target, purpose));
      if (!credential) throw new CliError("No saved credential is accessible.");
      return credential;
    },
    async remove(target, purpose) {
      operations.push(`remove:${purpose}`);
      credentials.delete(key(target, purpose));
    },
  };
  return { credentials, key, operations, store };
}

test(
  "validates login before storing and opts in to separate credentials per mapped target",
  { timeout: 30_000 },
  async (t) => {
    const { opts, stdout } = await fixture(t);
    const { operations, store } = memoryCredentials();
    const targetProject = "33333333-3333-4333-8333-333333333333";
    const cursor = Buffer.from(task.id).toString("base64url");
    let hasControl = false;
    const server = await listen(t, (req, res) => {
      if (
        req.url === `${resource}?projectId=${projectId}` &&
        req.auth === `Bearer ${syntheticToken}`
      )
        return json(res, { data: { state: "idle", revision: 6, control: hasControl } });
      if (req.url === `${resource}?projectId=${targetProject}`)
        return json(res, { data: { state: "idle", revision: 6, control: false } });
      if (req.url?.startsWith(taskResource) && req.auth === `Bearer ${syntheticTaskToken}`)
        return json(res, { data: [task], pagination: { nextCursor: cursor } });
      json(res, { error: { code: "FORBIDDEN", message: syntheticTaskToken } }, 403);
    });
    const withStore = { ...opts, credentialStore: store };
    const noPrompt = {
      ...withStore,
      readToken: () => assert.fail("This command must not prompt."),
    };
    await assert.rejects(
      runWorkspace(["login", "--kind", "timer"], noPrompt),
      /No project is mapped/,
    );
    await runWorkspace(setup(server.origin), withStore);
    assert.deepEqual(operations, []);
    await assert.rejects(
      runWorkspace(["login", "--kind", "timer-control"], withStore),
      /did not confirm timer control permission/,
    );
    assert.deepEqual(operations, []);
    await runWorkspace(["login", "--kind", "timer"], withStore);
    hasControl = true;
    await assert.rejects(
      runWorkspace(["login", "--kind", "timer"], withStore),
      /did not confirm timer read and start permission/,
    );
    const beforeCancel = server.requests.length;
    await assert.rejects(
      runWorkspace(["login", "--kind", "timer-control"], {
        ...withStore,
        readToken: async () => {
          throw new CliError("Token entry was cancelled.");
        },
      }),
      /was cancelled/,
    );
    assert.equal(server.requests.length, beforeCancel);
    assert.deepEqual(operations, ["save:timer"]);
    await runWorkspace(["login", "--kind", "timer-control"], withStore);
    const beforeTaskLogin = stdout.length;
    await runWorkspace(["login", "--kind", "tasks"], {
      ...withStore,
      readToken: async () => syntheticTaskToken,
    });
    assert.equal(server.requests.at(-1)?.url, `${taskResource}?limit=1`);
    assert.ok(!stdout.slice(beforeTaskLogin).join().includes(task.title));
    assert.deepEqual(operations, ["save:timer", "save:timer", "save:tasks"]);
    await runWorkspace(["status"], withStore);
    assert.equal(operations.at(-1), "save:tasks");
    await runWorkspace(["tasks", "--saved"], noPrompt);
    assert.ok(stdout.at(-1)?.endsWith(`workspace tasks --cursor ${cursor} --saved`));
    await runWorkspace(["status", "--saved"], noPrompt);
    assert.deepEqual(operations.slice(-2), ["read:tasks", "read:timer"]);
    const beforeLogout = server.requests.length;
    await runWorkspace(["logout", "--kind", "tasks"], noPrompt);
    assert.equal(server.requests.length, beforeLogout);
    await assert.rejects(runWorkspace(["tasks", "--saved"], noPrompt), /No saved credential/);
    await runWorkspace(["status", "--saved"], noPrompt);
    await runWorkspace(setup(server.origin, targetProject), withStore);
    const beforeOtherProject = server.requests.length;
    await assert.rejects(runWorkspace(["status", "--saved"], noPrompt), /No saved credential/);
    assert.equal(server.requests.length, beforeOtherProject);
    await assert.rejects(
      runWorkspace(["login", "--kind", "tasks"], {
        ...withStore,
        readToken: async () => syntheticTaskToken,
      }),
      /does not have task read permission/,
    );
    assert.equal(operations.filter((operation) => operation === "save:tasks").length, 1);
    assert.ok(
      !stdout.join().includes(syntheticToken) && !stdout.join().includes(syntheticTaskToken),
    );
  },
);

test(
  "uses a replacement saved credential for the original pending request after loss and revocation",
  { timeout: 30_000 },
  async (t) => {
    const { opts, configRoot, root, stdout } = await fixture(t);
    const { credentials, key, store } = memoryCredentials();
    const replacement = ["dwst", projectId, "C".repeat(43)].join("_");
    let patches = 0;
    const server = await listen(t, (req, res) => {
      if (req.method === "GET")
        return json(res, { data: { state: "idle", revision: 6, control: false } });
      if (++patches === 1) return res.destroy();
      if (req.auth !== `Bearer ${replacement}`) {
        return json(res, { error: { code: "UNAUTHENTICATED", message: syntheticToken } }, 401);
      }
      return json(res, {
        data: { state: "paused", revision: 73, startedRequest: false, replayed: true },
      });
    });
    const withStore = { ...opts, credentialStore: store };
    const noPrompt = {
      ...withStore,
      readToken: () => assert.fail("This command must not prompt."),
    };
    await runWorkspace(setup(server.origin), withStore);
    await runWorkspace(["login", "--kind", "timer"], withStore);
    await assert.rejects(runWorkspace(["start", "--saved"], noPrompt), /workspace start --saved/);
    const directory = join(configRoot, "developer-workspace");
    const file = (await readdir(directory)).find((name) => name.includes("-start-"));
    assert.ok(file);
    const original = await readFile(join(directory, file), "utf8");
    assert.ok(!original.includes(syntheticToken) && !original.includes(replacement));
    git(root, "symbolic-ref", "HEAD", "refs/heads/changed");
    await assert.rejects(runWorkspace(["start", "--saved"], noPrompt), /expired, or revoked/);
    await runWorkspace(["logout", "--kind", "timer"], noPrompt);
    await assert.rejects(runWorkspace(["start", "--saved"], noPrompt), /No saved credential/);
    const target = { server: server.origin, workspace: workspaceId, project: projectId };
    credentials.set(key(target, "timer"), "malformed saved token");
    await assert.rejects(
      runWorkspace(["start", "--saved"], noPrompt),
      /saved credential is invalid/,
    );
    assert.equal(await readFile(join(directory, file), "utf8"), original);
    await runWorkspace(["login", "--kind", "timer"], {
      ...withStore,
      readToken: async () => replacement,
    });
    assert.equal(await readFile(join(directory, file), "utf8"), original);
    await runWorkspace(["start", "--saved"], noPrompt);
    assert.match(stdout.at(-1) ?? "", /already recorded/);
    assert.ok(!stdout.join().includes(syntheticToken) && !stdout.join().includes(replacement));
    await assert.rejects(access(join(directory, file)), { code: "ENOENT" });
    const mutations = server.requests.filter((req) => req.method === "PATCH");
    assert.equal(mutations.length, 3);
    assert.ok(mutations.every((req) => req.body === mutations[0]!.body));
    assert.deepEqual(
      mutations.map((req) => req.auth),
      [`Bearer ${syntheticToken}`, `Bearer ${syntheticToken}`, `Bearer ${replacement}`],
    );
  },
);

function runNewProcess(
  cwd: string,
  env: NodeJS.ProcessEnv,
  args = ["start"],
  nodeArgs: string[] = [],
) {
  const url = new URL("./workspace.ts", import.meta.url).href;
  const source = `
    import { runWorkspace } from ${JSON.stringify(url)};
    try {
      const fixtureId = "11111111-1111-4111-8111-111111111111";
      const syntheticToken = ["dwst", fixtureId, "A".repeat(43)].join("_");
      await runWorkspace(${JSON.stringify(args)}, { allowLoopback: true, readToken: async () => {
        console.log("Test token prompt called");
        return syntheticToken;
      } });
    } catch (error) {
      process.stderr.write(error.message);
      process.exitCode = 1;
    }
  `;
  return new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [...nodeArgs, "--input-type=module", "--eval", source], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString("utf8");
    });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, output }));
  });
}

test(
  "finds linked and nested Git worktrees with Unicode paths, and distinguishes HEAD states",
  { timeout: 30_000 },
  async (t) => {
    const { root, env, cwd, temp } = await fixture(t);
    const worktree = await openGitWorktree(cwd, env);
    assert.equal(worktree.root, await realpath(root));
    assert.deepEqual(await worktree.snapshot(), { state: "unborn", branch: "first-brånch" });
    commit(root);
    assert.deepEqual(await worktree.snapshot(), { state: "named", branch: "first-brånch" });
    const linked = join(temp, "linked ü");
    git(root, "worktree", "add", "-b", "linked", linked);
    const secondWorktree = await openGitWorktree(linked, env);
    assert.equal(secondWorktree.root, await realpath(linked));
    assert.deepEqual(await secondWorktree.snapshot(), { state: "named", branch: "linked" });
    git(linked, "checkout", "--detach");
    assert.deepEqual(await secondWorktree.snapshot(), { state: "detached" });
    assert.deepEqual(await worktree.snapshot(), { state: "named", branch: "first-brånch" });
  },
);

test(
  "rejects non-Git, bare, missing-Git, and untrusted branch names before asking for a token",
  { timeout: 30_000 },
  async (t) => {
    const { temp, root, env } = await fixture(t);
    await assert.rejects(openGitWorktree(temp, env), /inside a Git worktree/);
    const bare = join(temp, "bare");
    git(temp, "init", "--bare", bare);
    await assert.rejects(openGitWorktree(bare, env), /inside a Git worktree/);
    await assert.rejects(openGitWorktree(root, { PATH: "" }), /Git was not found/);
    git(root, "symbolic-ref", "HEAD", "refs/heads/unsafe\u202ebranch");
    const worktree = await openGitWorktree(root, env);
    await assert.rejects(worktree.snapshot(), /cannot be sent safely/);
  },
);

test(
  "disregards remotes, hooks, repo executables, and Git environment overrides",
  { timeout: 30_000 },
  async (t) => {
    const { temp, root, env, cwd } = await fixture(t);
    git(root, "remote", "add", "origin", "https://nobody:synthetic@example.invalid/remote");
    git(root, "remote", "add", "backup", "file:///nonexistent");
    const hooks = join(temp, "hooks");
    const marker = join(cwd, "hook-ran");
    git(root, "config", "core.fsmonitor", join(hooks, "fsmonitor"));
    git(root, "config", "core.hooksPath", hooks);
    if (process.platform !== "win32") {
      await mkdir(hooks);
      const script = "#!/bin/sh\nprintf ran > hook-ran\nexit 88\n";
      await writeFile(join(hooks, "fsmonitor"), script, { mode: 0o700 });
      await writeFile(join(hooks, "reference-transaction"), script, { mode: 0o700 });
      await writeFile(join(cwd, "git"), "#!/bin/sh\nexit 99\n", { mode: 0o700 });
    }
    const worktree = await openGitWorktree(cwd, {
      ...env,
      PATH: `${cwd}${delimiter}${env.PATH}`,
      GIT_DIR: join(temp, "wrong-repo"),
      GIT_WORK_TREE: temp,
      GIT_CONFIG_COUNT: "1",
    });
    assert.equal(worktree.root, await realpath(root));
    assert.deepEqual(await worktree.snapshot(), { state: "unborn", branch: "first-brånch" });
    await assert.rejects(access(marker), { code: "ENOENT" });
  },
);

test(
  "binds setup to an explicit project, refuses repository state and unsafe app origins",
  { timeout: 30_000 },
  async (t) => {
    const { opts, env, root, configRoot, temp } = await fixture(t);
    const server = await listen(t, (req, res) => {
      if (req.url === `${resource}?projectId=${projectId}`)
        json(res, { data: { state: "idle", revision: 4 } });
      else json(res, { error: { code: "FORBIDDEN", message: syntheticToken } }, 403);
    });
    await assert.rejects(runWorkspace(["start"], opts), /No project is mapped/);
    await assert.rejects(runWorkspace(setup("http://192.0.2.1:1010"), opts), /must use HTTPS/);
    await assert.rejects(
      runWorkspace(setup("https://test:secret@example.invalid"), opts),
      /without credentials/,
    );
    await assert.rejects(
      runWorkspace(setup(server.origin), { ...opts, allowLoopback: false }),
      /must use HTTPS/,
    );
    const inside = join(root, "would-be-config");
    await assert.rejects(
      runWorkspace(setup(server.origin), {
        ...opts,
        env: { ...env, XDG_CONFIG_HOME: inside, LOCALAPPDATA: inside },
      }),
      /outside the Git worktree/,
    );
    if (process.platform !== "win32") {
      const alias = join(temp, "inside-alias");
      await symlink(root, alias);
      await assert.rejects(
        runWorkspace(setup(server.origin), { ...opts, env: { ...env, XDG_CONFIG_HOME: alias } }),
        /outside the Git worktree/,
      );
    }
    const wrong = "33333333-3333-4333-8333-333333333333";
    await assert.rejects(
      runWorkspace(setup(server.origin, wrong), opts),
      /does not have permission/,
    );
    await assert.rejects(runWorkspace(["start"], opts), /No project is mapped/);
    await runWorkspace(setup(server.origin), opts);
    assert.equal(server.requests.length, 2);
    assert.equal(server.requests[1]?.auth, `Bearer ${syntheticToken}`);
    const files = await readdir(join(configRoot, "developer-workspace"));
    assert.equal(files.length, 1);
    const mapping = await readFile(join(configRoot, "developer-workspace", files[0]!), "utf8");
    assert.deepEqual(JSON.parse(mapping), {
      server: server.origin,
      workspace: workspaceId,
      project: projectId,
    });
    assert.ok(!mapping.includes(root) && !mapping.includes(syntheticToken));
  },
);

test(
  "uses the exact saved start across a lost response and a new process after checkout changes",
  { timeout: 30_000 },
  async (t) => {
    const { opts, root, cwd, env, configRoot, stdout } = await fixture(t);
    commit(root);
    let patches = 0;
    const server = await listen(t, (req, res) => {
      if (req.method === "GET") return json(res, { data: { state: "idle", revision: 6 } });
      if (++patches === 1) return res.destroy();
      json(res, { data: { state: "paused", revision: 8, startedRequest: false } });
    });
    await runWorkspace(setup(server.origin), opts);
    await assert.rejects(runWorkspace(["start"], opts), /retry the saved request/);
    const saved = (await readdir(join(configRoot, "developer-workspace"))).find((name) =>
      name.includes("-start-"),
    );
    assert.ok(saved);
    const content = await readFile(join(configRoot, "developer-workspace", saved), "utf8");
    assert.ok(!content.includes(syntheticToken) && !content.includes(root));
    assert.deepEqual(JSON.parse(content).input.gitContext, {
      state: "named",
      branch: "first-brånch",
    });
    git(root, "checkout", "-b", "another");
    await assert.rejects(runWorkspace(setup(server.origin), opts), /retry the saved timer start/i);
    const restarted = await runNewProcess(cwd, env);
    assert.equal(restarted.code, 0, restarted.output);
    const mutations = server.requests.filter((req) => req.method === "PATCH");
    assert.equal(mutations.length, 2);
    assert.equal(mutations[0]?.body, mutations[1]?.body);
    assert.deepEqual(Object.keys(JSON.parse(mutations[0]!.body)), [
      "action",
      "projectId",
      "revision",
      "requestKey",
      "gitContext",
    ]);
    assert.match(restarted.output, /already recorded/);
    assert.match(restarted.output, /Branch first-brånch/);
    assert.doesNotMatch(restarted.output, /Branch another/);
    assert.ok(
      !restarted.output.includes(syntheticToken) && !stdout.join().includes(syntheticToken),
    );
    assert.ok(
      !(await readdir(join(configRoot, "developer-workspace"))).some((name) =>
        name.includes("-start-"),
      ),
    );
  },
);

test(
  "does not follow redirects or replace a rejected start automatically",
  { timeout: 30_000 },
  async (t) => {
    const { opts } = await fixture(t);
    const destination = await listen(t, (_req, res) => json(res, null));
    const redirect = await listen(t, (_req, res) => {
      res.writeHead(308, { location: destination.origin });
      res.end();
    });
    await assert.rejects(runWorkspace(setup(redirect.origin), opts), /Redirects are refused/);
    assert.equal(destination.requests.length, 0);

    const conflict = await listen(t, (req, res) => {
      if (req.method === "GET") json(res, { data: { state: "idle", revision: 6 } });
      else
        json(
          res,
          { error: { code: "CONFLICT", message: syntheticToken, requestId: workspaceId } },
          409,
        );
    });
    await runWorkspace(setup(conflict.origin), opts);
    await assert.rejects(runWorkspace(["start"], opts), /conflicts with current state/);
    assert.equal(conflict.requests.filter((req) => req.method === "PATCH").length, 1);
  },
);

test(
  "keeps unfinished timer details private when the older server cannot confirm the project",
  { timeout: 30_000 },
  async (t) => {
    const { opts, stdout } = await fixture(t);
    let state = "running";
    const server = await listen(t, (_req, res) => json(res, { data: { state, revision: 10 } }));
    await runWorkspace(setup(server.origin), opts);
    await assert.rejects(runWorkspace(["start"], opts), /unfinished timer.*did not confirm/);
    state = "paused";
    await assert.rejects(runWorkspace(["start"], opts), /unfinished timer.*did not confirm/);
    await runWorkspace(["status"], opts);
    assert.match(stdout.at(-1) ?? "", /unfinished timer/);
    assert.doesNotMatch(stdout.at(-1) ?? "", /running|paused/);
    assert.equal(server.requests.filter((req) => req.method === "PATCH").length, 0);
  },
);

test(
  "refuses Node request, terminal, and TLS diagnostics before prompting",
  { timeout: 30_000 },
  async (t) => {
    const { root, env, temp } = await fixture(t);
    const trap = await listen(t, (_req, res) => json(res, null));
    const args = setup(trap.origin.replace("http:", "https:"));
    for (const NODE_DEBUG of ["hTtP*", "stream", "net", "child_process"]) {
      const attempt = await runNewProcess(root, { ...env, NODE_DEBUG }, args);
      assert.equal(attempt.code, 1);
      assert.match(attempt.output, /Disable Node diagnostics/);
      assert.doesNotMatch(attempt.output, /Test token prompt called/);
      assert.ok(!attempt.output.includes(syntheticToken));
    }

    const keyLog = join(temp, "key-log");
    const trace = await runNewProcess(root, env, args, [`--tls-keylog=${keyLog}`]);
    assert.equal(trace.code, 1);
    assert.match(trace.output, /Disable Node diagnostics/);
    assert.doesNotMatch(trace.output, /Test token prompt called/);
    assert.ok(!trace.output.includes(syntheticToken));
    assert.equal(trap.requests.length, 0);
    await assert.rejects(access(keyLog), { code: "ENOENT" });
  },
);

test(
  "uses read-only status and refuses a timer on another project or a basic token",
  { timeout: 30_000 },
  async (t) => {
    const { opts, root, stdout } = await fixture(t);
    let snapshot = { state: "running", revision: 10, projectMatches: false, control: true };
    const server = await listen(t, (_req, res) => json(res, { data: snapshot }));
    await runWorkspace(setup(server.origin), opts);
    await assert.rejects(runWorkspace(["start"], opts), /Another project has an unfinished timer/);
    git(root, "symbolic-ref", "HEAD", "refs/heads/unsafe\u202ebranch");
    await runWorkspace(["status"], opts);
    assert.equal(stdout.at(-1), "Another project has an unfinished timer.");
    await assert.rejects(runWorkspace(["pause"], opts), /Another project/);
    snapshot = { ...snapshot, projectMatches: true, control: false };
    await runWorkspace(["status"], opts);
    assert.equal(stdout.at(-1), "The mapped timer is running.");
    await assert.rejects(runWorkspace(["pause"], opts), /timer control token/);
    snapshot = { ...snapshot, control: true };
    await assert.rejects(runWorkspace(["resume"], opts), /already running/);
    snapshot = { ...snapshot, state: "paused" };
    await assert.rejects(runWorkspace(["pause"], opts), /already paused/);
    assert.equal(server.requests.filter((req) => req.method === "PATCH").length, 0);
  },
);

for (const action of ["pause", "resume", "stop"] as const) {
  test(
    `retries an exact ${action} after response loss, revocation and restart`,
    { timeout: 30_000 },
    async (t) => {
      const { opts, cwd, root, env, configRoot, stdout } = await fixture(t);
      const initial = action === "resume" ? "paused" : "running";
      let patches = 0;
      const server = await listen(t, (req, res) => {
        if (req.method === "GET") {
          return json(res, {
            data: { state: initial, revision: 10, projectMatches: true, control: true },
          });
        }
        switch (++patches) {
          case 1:
            return res.destroy();
          case 2:
            return json(res, { error: { code: "UNAUTHENTICATED" } }, 401);
          default:
            return json(res, {
              data: { state: "running", revision: 99, projectMatches: true, replayed: true },
            });
        }
      });
      await runWorkspace(setup(server.origin), opts);
      await assert.rejects(runWorkspace([action], opts), /retry the saved request/);
      const directory = join(configRoot, "developer-workspace");
      const file = (await readdir(directory)).find((name) => name.includes(`-${action}-`));
      assert.ok(file);
      const contents = await readFile(join(directory, file), "utf8");
      assert.ok(!contents.includes(syntheticToken) && !contents.includes(root));
      assert.equal(JSON.parse(contents).input.billable, action === "stop" ? false : undefined);
      git(root, "checkout", "-b", "changed");
      await runWorkspace(["status"], opts);
      assert.match(stdout.at(-1) ?? "", /is pending/);
      await assert.rejects(runWorkspace(["start"], opts), new RegExp(`workspace ${action}`));

      const revoked = await runNewProcess(cwd, env, [action]);
      assert.equal(revoked.code, 1);
      assert.match(revoked.output, /expired, or revoked/);
      assert.equal(await readFile(join(directory, file), "utf8"), contents);
      const replay = await runNewProcess(cwd, env, [action]);
      assert.equal(replay.code, 0, replay.output);
      assert.match(replay.output, /already recorded. No new action was taken/);
      if (action === "stop") assert.match(replay.output, /non-billable/);
      assert.doesNotMatch(replay.output, /Timer (paused|resumed|stopped)\./);
      assert.ok(!replay.output.includes(syntheticToken));
      await assert.rejects(access(join(directory, file)), { code: "ENOENT" });
      const mutations = server.requests.filter((req) => req.method === "PATCH");
      assert.equal(mutations.length, 3);
      for (const req of mutations) {
        assert.equal(req.url, `${resource}?projectId=${projectId}`);
        assert.equal(req.body, mutations[0]!.body);
      }
      const input = JSON.parse(mutations[0]!.body);
      assert.equal(input.revision, 10);
      assert.equal(input.action, action);
      assert.equal(input.billable, action === "stop" ? false : undefined);
      assert.equal(input.gitContext, undefined);
    },
  );
}

test(
  "reports a new control action and leaves a stale request rejected",
  { timeout: 30_000 },
  async (t) => {
    const { opts, stdout } = await fixture(t);
    const server = await listen(t, (req, res) => {
      if (req.method === "GET") {
        return json(res, {
          data: { state: "running", revision: 10, projectMatches: true, control: true },
        });
      }
      if (JSON.parse(req.body).action === "pause") {
        return json(res, { data: { state: "paused", revision: 11, replayed: false } });
      }
      json(res, { error: { code: "CONFLICT", requestId: workspaceId } }, 409);
    });
    await runWorkspace(setup(server.origin), opts);
    await runWorkspace(["pause"], opts);
    assert.equal(stdout.at(-1), "Timer paused.");
    await assert.rejects(runWorkspace(["stop"], opts), /workspace status/);
    assert.equal(server.requests.filter((req) => req.method === "PATCH").length, 2);
  },
);

test(
  "reads the mapped tasks, paginates explicitly, and preserves a pending timer request",
  { timeout: 30_000 },
  async (t) => {
    const { opts, configRoot, stdout } = await fixture(t);
    const cursor = Buffer.from(task.id).toString("base64url");
    const server = await listen(t, (req, res) => {
      if (req.method === "PATCH") return res.destroy();
      if (req.url === `${resource}?projectId=${projectId}`) {
        return json(res, { data: { state: "idle", revision: 6 } });
      }
      if (req.url === `${taskResource}?limit=20`) {
        return json(res, { data: [task], pagination: { nextCursor: cursor } });
      }
      if (req.url === `${taskResource}?limit=20&cursor=${cursor}`) {
        return json(res, { data: [], pagination: { nextCursor: null } });
      }
      if (req.url === `${taskResource}/${task.id}`) {
        return json(res, { data: { ...task, description: "First line\nSecond line" } });
      }
      json(res, null, 404);
    });
    await runWorkspace(setup(server.origin), opts);
    await assert.rejects(runWorkspace(["start"], opts), /retry the saved request/);
    const directory = join(configRoot, "developer-workspace");
    const files = await readdir(directory);
    const saved = files.find((name) => name.includes("-start-"));
    assert.ok(saved);
    const contents = await readFile(join(directory, saved), "utf8");

    const readToken = async () => {
      assert.equal(
        stdout.at(-1),
        `Server ${server.origin}\nWorkspace ${workspaceId}\nProject ${projectId}`,
      );
      return syntheticTaskToken;
    };
    await runWorkspace(["tasks"], { ...opts, readToken });
    assert.match(stdout.at(-1) ?? "", /BUG  HIGH  IN_PROGRESS  Prüfen/);
    assert.ok(stdout.at(-1)?.endsWith(`workspace tasks --cursor ${cursor}`));
    assert.equal(server.requests.at(-1)?.url, `${taskResource}?limit=20`);
    await runWorkspace(["tasks", "--cursor", cursor], { ...opts, readToken });
    assert.equal(stdout.at(-1), "No tasks on this page.");
    await runWorkspace(["tasks", "show", task.id.toUpperCase()], { ...opts, readToken });
    assert.match(stdout.at(-1) ?? "", /Description:\n  First line\n  Second line/);
    const requests = server.requests.filter((request) => request.url?.startsWith(taskResource));
    assert.equal(requests.length, 3);
    for (const request of requests) {
      assert.equal(request.body, "");
      assert.equal(request.method, "GET");
      assert.equal(request.auth, `Bearer ${syntheticTaskToken}`);
    }
    assert.deepEqual(await readdir(directory), files);
    assert.equal(await readFile(join(directory, saved), "utf8"), contents);
    assert.ok(!stdout.join().includes(syntheticTaskToken));
  },
);

test(
  "checks task arguments and mapping before prompting and never sends a cancelled or timer token",
  { timeout: 30_000 },
  async (t) => {
    const { opts } = await fixture(t);
    const server = await listen(t, (_req, res) =>
      json(res, { data: { state: "idle", revision: 0 } }),
    );
    let prompts = 0;
    let cancel = true;
    const readToken = async () => {
      prompts++;
      if (cancel) throw new CliError("Token entry was cancelled.");
      return syntheticToken;
    };
    const withPrompt = { ...opts, readToken };
    await assert.rejects(runWorkspace(["tasks"], withPrompt), /No project is mapped/);
    await assert.rejects(runWorkspace(["tasks", "show", "../other"], withPrompt), /task UUID/);
    await assert.rejects(
      runWorkspace(["tasks", "--cursor", "other\x1b[2J"], withPrompt),
      /page cursor/,
    );
    await assert.rejects(runWorkspace(["tasks", "--cursor", "x\n"], withPrompt), /page cursor/);
    assert.equal(prompts, 0);

    await runWorkspace(setup(server.origin), opts);
    await assert.rejects(runWorkspace(["tasks"], withPrompt), /entry was cancelled/);
    cancel = false;
    await assert.rejects(runWorkspace(["tasks"], withPrompt), /Use a task read token/);
    assert.equal(prompts, 2);
    assert.equal(server.requests.length, 1);
  },
);

test(
  "bounds task responses, refuses redirects, and prints only terminal-safe text",
  { timeout: 30_000 },
  async (t) => {
    const { opts, stdout } = await fixture(t);
    const trap = await listen(t, (_req, res) => json(res, null));
    let handle = (_req: Request, response: ServerResponse) =>
      json(response, {
        data: {
          ...task,
          title: "\x1b[2Jfaux\nheader\u202e",
          description: `\x1b]8;;https://example.invalid\x07line\n\rNext\u009b☀\u2028${syntheticTaskToken}`,
        },
      });
    const server = await listen(t, (req, res) => {
      if (req.url?.startsWith(resource)) json(res, { data: { state: "idle", revision: 0 } });
      else handle(req, res);
    });
    await runWorkspace(setup(server.origin), opts);
    const readOpts = { ...opts, readToken: async () => syntheticTaskToken };
    const show = ["tasks", "show", task.id];
    await runWorkspace(show, readOpts);
    const output = stdout.at(-1) ?? "";
    assert.ok(!output.includes(syntheticTaskToken));
    assert.ok(
      output.includes("Title: \\u{1b}[2Jfaux\\u{a}header\\u{202e}") &&
        output.includes("\\u{7}line\n  \\u{d}Next\\u{9b}☀\\u{2028}[redacted]"),
      output,
    );
    assert.doesNotMatch(output.replaceAll("\n", ""), /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);

    handle = (_req, res) => {
      res.writeHead(308, { location: trap.origin });
      res.end();
    };
    await assert.rejects(runWorkspace(show, readOpts), /Redirects are refused/);
    assert.equal(trap.requests.length, 0);

    handle = (_req, res) =>
      json(res, { error: { code: "FORBIDDEN", message: syntheticTaskToken } }, 403);
    await assert.rejects(runWorkspace(show, readOpts), {
      message: "This token does not have task read permission for the mapped project.",
    });
    handle = (_req, res) => json(res, { data: { ...task, description: "A".repeat(65_536) } });
    await assert.rejects(runWorkspace(show, readOpts), /did not return a valid response/);
    handle = (_req, res) =>
      json(res, { data: Array(21).fill(task), pagination: { nextCursor: null } });
    await assert.rejects(runWorkspace(["tasks"], readOpts), /did not return valid task data/);
    handle = (_req, res) =>
      json(res, { data: [task], pagination: { nextCursor: "fake;touch file" } });
    await assert.rejects(runWorkspace(["tasks"], readOpts), /did not return valid task data/);
  },
);
