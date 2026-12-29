import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { herdrConsent } from "@devws/contracts/herdr-consent";
import { HerdrSubmissionInput } from "@devws/contracts/herdr-values";
import { address, agent, fakeHerdrCore, PLANTED } from "./fixtures/herdr-core-server.ts";
import { syntheticHttps } from "./fixtures/herdr-https.ts";
import { Sessions, bindingFor } from "./herdr-sessions.ts";
import { HerdrLocalState } from "./herdr-local-state.ts";

const options = {
  skip: process.platform !== "linux" || process.geteuid?.() === 0,
  timeout: 45_000,
};
const cli = fileURLToPath(new URL("./workspace.ts", import.meta.url));
const preload = new URL("./fixtures/herdr-service-child.ts", import.meta.url).href;
const unit = "devws-herdr-core.service";
const id = randomUUID();
const credential = `herdr1.${id}.${"A".repeat(43)}`;
const row = (state: string) => agent("t7k", state, "pi", process.pid);

async function until(done: () => boolean) {
  const end = performance.now() + 15_000;
  while (!done()) {
    assert.ok(performance.now() < end, "Condition timeout");
    await sleep(10);
  }
}

async function setup(t: TestContext, fallback = false) {
  const core = await fakeHerdrCore(t);
  core.terminals = [row("working")];
  const home = core.runtime;
  const config = join(home, fallback ? ".config" : "user config");
  const path = join(config, "systemd", "user", unit);
  const control = join(home, "manager");
  const directory = join(home, `state "%$'\\`);
  const queue = join(directory, "queue.json");
  const requests: HerdrSubmissionInput[] = [];
  const intake = { status: 204 };
  const server = await syntheticHttps(t, home, (req, res) => {
    let body = "";
    req.setEncoding("utf8").on("data", (part: string) => (body += part));
    req.on("end", () => {
      assert.equal(req.url, "/api/v1/herdr/intake");
      assert.equal(req.headers.authorization, `Bearer ${credential}`);
      assert.doesNotMatch(body.replaceAll(home, "/"), /PLANTED_SECRET|herdr1\.|t7k/);
      requests.push(HerdrSubmissionInput.parse(JSON.parse(body)));
      if (intake.status === -1) return;
      if (!intake.status) {
        res.destroy();
        return;
      }
      res.writeHead(intake.status).end(intake.status === 204 ? undefined : PLANTED);
    });
  });
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: "test",
    HOME: home,
    XDG_RUNTIME_DIR: home,
    XDG_CONFIG_HOME: fallback ? undefined : config,
    NODE_EXTRA_CA_CERTS: server.cert,
    DBUS_SESSION_BUS_ADDRESS: "unix:path=/synthetic",
    TEST_KEY: createHash("sha256")
      .update(JSON.stringify(["herdr-core", server.origin, id]))
      .digest("hex"),
    TEST_VALUE: credential,
    TEST_CONTROL: control,
    TEST_FRAGMENT: path,
    TEST_TTY: "in err",
    TEST_INFO: "ActiveState=active\nUnitFileState=enabled\nExecMainStatus=0",
  };
  const args = [
    "--provider",
    "herdr-core",
    "--server",
    server.origin,
    "--device",
    id,
    "--state",
    directory,
  ];
  const install = ["service", "install", ...args];
  const contents = () => readFileSync(path, "utf8");
  const settings = () => /^Environment=DEVWS_HERDR_SERVICE=(.+)$/m.exec(contents())![1]!;
  const calls = () =>
    existsSync(control)
      ? readFileSync(control, "utf8")
          .trim()
          .split("\n")
          .map((line) => {
            const args = JSON.parse(line) as string[];
            assert.equal(args[0], "--user");
            if (args[1] === "daemon-reload") assert.deepEqual(args, ["--user", "daemon-reload"]);
            else assert.equal(args.at(-1), unit);
            if (args[1] === "show")
              assert.match(
                args[2]!,
                /^--property=FragmentPath,DropInPaths,ActiveState,UnitFileState,ExecMainCode,ExecMainStatus,Result$/,
              );
            return args[1];
          })
      : [];
  function start(command: string[], extra: NodeJS.ProcessEnv = {}, answer = "yes\n") {
    const child = spawn(process.execPath, ["--import", preload, cli, "herdr", ...command], {
      env: { ...env, ...extra },
      stdio: ["pipe", "pipe", "pipe", "ipc"],
    });
    let text = "";
    const messages: unknown[] = [];
    child.on("message", (message) => messages.push(message));
    child.stdout!.on("data", (chunk) => (text += chunk));
    child.stderr!.on("data", (chunk) => (text += chunk));
    child.stdin!.on("error", () => {});
    child.stdin!.end(answer);
    const done = once(child, "close").then(([code]) => code);
    t.after(async () => {
      child.kill("SIGKILL");
      await done;
    });
    const end = async (expected = 0) => {
      assert.equal(await done, expected, text);
      assert.ok(!messages.includes("unsafe"));
      assert.doesNotMatch(text.replaceAll(home, "/"), /PLANTED_SECRET|herdr1\.|t7k/);
      if (command[0] !== "service" || !command[1]) assert.doesNotMatch(text, /devws-core-/);
      return text;
    };
    return { child, end, messages, text: () => text };
  }
  const command = (name: string, extra?: NodeJS.ProcessEnv) => start(["service", name], extra);
  const worker = (extra?: NodeJS.ProcessEnv) =>
    start(["service"], { DEVWS_HERDR_SERVICE: settings(), ...extra });
  const baseline = async () => {
    await until(() => requests.at(-1)?.kind === "heartbeat");
    const result = requests.at(-2)!;
    assert.equal(result.kind, "baseline");
    return result;
  };
  return {
    core,
    home,
    config,
    path,
    control,
    directory,
    queue,
    requests,
    intake,
    server,
    env,
    args,
    install,
    contents,
    settings,
    calls,
    start,
    command,
    worker,
    baseline,
  };
}

test(
  "owner consent, fixed private unit, replacement, status, stop and removal",
  options,
  async (t) => {
    const { core, path, server, install, start, contents, settings, calls, command, directory } =
      await setup(t);
    assert.match(await command("status").end(), /Not installed/);
    const text = await start(install).end();
    assert.ok(text.includes(herdrConsent));
    assert.ok(text.includes(`Server ${server.origin}\nDevice ${id}`));
    assert.match(text, /every login.*\nType yes/);
    assert.deepEqual(calls(), ["show", "stop", "daemon-reload", "show", "enable", "start"]);
    assert.deepEqual(readdirSync(dirname(path)), [unit]);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const first = contents();
    assert.ok(first.includes(`ExecStart="${process.execPath}" "${cli}" herdr service\n`));
    assert.deepEqual(JSON.parse(Buffer.from(settings(), "base64url").toString()), [
      process.execPath,
      cli,
      server.origin,
      id,
      directory,
      core.endpoint,
    ]);
    assert.doesNotMatch(first, /herdr1\.|PLANTED_SECRET|default\.sock|sudo|linger/);
    for (const line of [
      "Type=exec",
      "# Format=1",
      "StartLimitIntervalSec=0",
      "NoNewPrivileges=yes",
      "UMask=0077",
      "LimitCORE=0",
      "StandardOutput=journal",
      "StandardError=null",
      "WantedBy=default.target",
      "UnsetEnvironment=NODE_OPTIONS NODE_DEBUG NODE_DEBUG_NATIVE",
    ])
      assert.ok(first.split("\n").includes(line), line);
    assert.deepEqual(
      first.split("\n").filter((line) => line.startsWith("Restart")),
      [
        "Restart=on-failure",
        "RestartPreventExitStatus=1 64 65 66 67 68 69 203",
        "RestartForceExitStatus=SIGHUP SIGPIPE SIGTERM SIGINT",
        "RestartSec=60s",
      ],
    );
    assert.equal(
      await command("status").end(),
      `Installed, enabled. Running.\nServer ${server.origin}\nDevice ${id}\n`,
    );
    const changed = [...install.slice(0, -1), directory + "2", "--endpoint", core.endpoint];
    assert.match(await start(changed, {}, "no\n").end(1), /Type yes/);
    assert.equal(contents(), first);
    assert.match(await start(changed).end(), /Type yes/);
    assert.notEqual(contents(), first);
    assert.deepEqual(calls().slice(-6), [
      "show",
      "stop",
      "daemon-reload",
      "show",
      "enable",
      "start",
    ]);
    assert.match(
      await command("status", { TEST_CONTROL: undefined }).end(1),
      /systemctl --user show failed/,
    );
    assert.match(await command("stop").end(), /next login/);
    assert.match(await command("start").end(), /Started/);
    assert.match(
      await command("remove").end(),
      /login and enrollment remain[\s\S]*logout --provider herdr-core[\s\S]*Revoke device/,
    );
    assert.deepEqual(calls().slice(-7), [
      "stop",
      "show",
      "start",
      "stop",
      "show",
      "disable",
      "daemon-reload",
    ]);
    assert.ok(!existsSync(path));
    assert.match(await command("status").end(), /Not installed/);
  },
);

test(
  "installation needs a terminal, an exact yes, a saved login and valid run settings",
  options,
  async (t) => {
    const { install, start, path, calls, core, command, directory } = await setup(t);
    for (const tty of ["in", "err", ""])
      assert.match(await start(install, { TEST_TTY: tty }).end(1), /interactive terminal/);
    for (const answer of ["", "y\n", "yes!\n", "YES\n"])
      assert.match(await start(install, {}, answer).end(1), /cancelled/);
    for (const value of [undefined, PLANTED])
      assert.match(
        await start(install, { TEST_VALUE: value }).end(1),
        /workspace herdr login --provider herdr-core/,
      );
    for (const command of [
      ["service"],
      ["service", "unknown"],
      ["service", "remove", "extra"],
      [...install, "--yes"],
      [...install, "--hooks"],
      [...install, "--scope", "session"],
      [...install, "--endpoint", "relative"],
      [...install, "--endpoint", core.endpoint, "--endpoint", core.endpoint],
      [...install.slice(0, -1), "relative"],
      [...install.slice(0, -1), directory + "\n"],
      install.slice(0, -2),
      install.map((s) => (s === id ? "invalid" : s)),
      install.map((s) => (s.startsWith("https:") ? "http://example.com" : s)),
      install.map((s) => (s === "herdr-core" ? "herdr" : s)),
      [...install.slice(0, 2), ...install.slice(4)],
    ])
      await start(command).end(1);
    assert.match(await command("start").end(1), /directory is missing/);
    mkdirSync(directory, { mode: 0o700 });
    chmodSync(directory, 0o755);
    assert.match(await start(install).end(1), /private --state/);
    await core.stop();
    assert.match(await start(install).end(1), /no herdr-core socket/);
    assert.deepEqual(calls(), []);
    assert.ok(!existsSync(path));
  },
);

test("foreign files, links, manager overrides and concurrent installs", options, async (t) => {
  const { path, home, install, command, start, calls, control, contents } = await setup(t, true);
  mkdirSync(dirname(path), { recursive: true });
  const other = join(home, "other");
  writeFileSync(other, "foreign", { mode: 0o600 });
  symlinkSync(other, path);
  await start(install).end(1);
  await command("remove").end(1);
  assert.equal(readFileSync(other, "utf8"), "foreign");
  unlinkSync(path);
  writeFileSync(path, "foreign", { mode: 0o600 });
  await start(install).end(1);
  await command("remove").end(1);
  assert.equal(contents(), "foreign");
  assert.deepEqual(
    calls().filter((c) => c !== "show"),
    ["stop", "disable", "stop", "disable"],
  );
  unlinkSync(path);
  unlinkSync(control);
  const hold = join(home, "release");
  const first = start(install, { TEST_HOLD: hold });
  await until(() => existsSync(control));
  assert.match(await start(install).end(1), /lock/);
  writeFileSync(hold, "");
  await first.end();
  const owned = contents();
  for (const extra of [
    { TEST_FRAGMENT: other },
    { TEST_FRAGMENT: "" },
    { TEST_INFO: "DropInPaths=/one/service.d/bad" },
    { TEST_INFO: "DropInPaths=/one/unit.service.d/custom.conf" },
    { TEST_INFO: "DropInPaths=/one/service.d/a.conf /one/unit.service.d/custom.conf" },
  ]) {
    const before = calls().length;
    await command("start", extra).end(1);
    assert.match(
      await start(install, extra).end(1),
      extra.TEST_FRAGMENT === ""
        ? /did not load/
        : extra.TEST_FRAGMENT
          ? /another unit file/
          : /unsafe/,
    );
    assert.ok(!calls().slice(before).includes("stop"));
    assert.equal(contents(), owned);
  }
  linkSync(path, other + "2");
  await command("remove").end(1);
  unlinkSync(other + "2");
  chmodSync(path, 0o644);
  await start(install).end(1);
  chmodSync(path, 0o600);
  for (const edited of [owned.replace("Format=1", "Format=2"), "# foreign\n" + owned]) {
    writeFileSync(path, edited);
    await start(install).end(1);
    assert.match(
      await command("remove").end(1),
      /stopped and disabled.*devws-herdr-core.service.*unrecognized/,
    );
    assert.equal(contents(), edited);
  }
});

test(
  "each manager failure gives recovery instructions and permits recovery",
  options,
  async (t) => {
    const { install, path, command, start } = await setup(t);
    for (const action of ["daemon-reload", "show", "enable", "start"]) {
      const message = await start(install, { TEST_FAIL: action }).end(1);
      assert.ok(message.includes(`systemctl --user ${action} failed`));
      assert.match(
        message,
        action === "daemon-reload" ? /Run systemctl --user daemon-reload/ : /Repeat the command/,
      );
      await command("remove").end();
      assert.ok(!existsSync(path));
    }
    await start(install).end();
    assert.match(
      await start(install, { TEST_FAIL: "daemon-reload", TEST_INFO: "ActiveState=inactive" }).end(
        1,
      ),
      /Installation failed. Stopped.*daemon-reload/,
    );
    for (const action of ["stop", "disable", "daemon-reload"]) {
      const message = await command("remove", { TEST_FAIL: action }).end(1);
      assert.ok(message.includes(`systemctl --user ${action} failed`));
      assert.equal(existsSync(path), action !== "daemon-reload");
    }
    await start(install).end();
    await command("remove").end();
  },
);

test(
  "status describes each end without agent data and detects moved binaries",
  options,
  async (t) => {
    const { home, install, command, start, path, contents, settings } = await setup(t);
    await start(install).end();
    for (const [code, description] of [
      [78, "free space"],
      [79, "refused the request"],
      [64, "settings"],
      [65, "generation"],
      [66, "enrollment"],
      [67, "lost its approval"],
      [68, "Invalid saved credential"],
      [69, "session journal"],
      [75, "keyring"],
      [76, "Waiting for herdr-core"],
      [77, "already uses"],
      [1, "install again"],
      [203, "install again"],
      [99, "failed"],
    ] as const) {
      const status = await command("status", {
        TEST_INFO: `ActiveState=${code >= 75 && code < 80 ? "activating" : "failed"}\nUnitFileState=disabled\nExecMainStatus=${code}\nStatusText=${PLANTED}`,
      }).end();
      assert.match(status, /Installed, disabled/);
      assert.ok(status.includes(description));
      assert.match(
        status,
        code >= 75 && code < 80 ? /Waiting, next attempt within one minute/ : /Ended/,
      );
    }
    assert.match(
      await command("status", { TEST_INFO: "Result=signal\nActiveState=failed" }).end(),
      /signal/,
    );
    for (const code of [0, 15, 75, 76, 79]) {
      const stopped = await command("status", {
        TEST_INFO: `ActiveState=inactive\nExecMainStatus=${code}\nResult=success`,
      }).end();
      assert.match(stopped, /Stopped\.\nServer/);
    }
    for (const result of ["signal", "core-dump", "oom-kill"]) {
      assert.match(
        await command("status", {
          TEST_INFO: `ActiveState=activating\nExecMainStatus=1\nResult=${result}`,
        }).end(),
        /Waiting, next attempt within one minute.*signal/,
      );
    }
    assert.match(
      await command("status", { TEST_INFO: "ActiveState=reloading\nExecMainStatus=75" }).end(),
      /Running.\nServer/,
    );
    assert.match(
      await command("status", { TEST_INFO: "ActiveState=deactivating\nExecMainStatus=75" }).end(),
      /Stopping.\nServer/,
    );
    for (const [type, status] of [
      [2, 1],
      [3, 1],
      [2, 15],
      [2, 13],
    ]) {
      const text = await command("status", {
        TEST_INFO: `ActiveState=activating\nExecMainCode=${type}\nExecMainStatus=${status}\nResult=success`,
      }).end();
      assert.match(text, /Waiting, next attempt within one minute.*signal/);
      assert.doesNotMatch(text, /Node|Service failed/);
    }
    const original = contents();
    const encoded = settings();
    for (const index of [0, 1]) {
      const values = JSON.parse(Buffer.from(encoded, "base64url").toString());
      const moved = join(home, "missing file");
      const updated = original.replace(values[index], moved);
      values[index] = moved;
      writeFileSync(
        path,
        updated.replace(encoded, Buffer.from(JSON.stringify(values)).toString("base64url")),
      );
      assert.match(await command("status").end(), /install again/);
      assert.match(await command("start").end(1), /install again/);
    }
    await start(install).end();
    assert.equal(contents(), original);
  },
);

test(
  "locked keyring, absent socket and both directions of endpoint contention recover",
  options,
  async (t) => {
    const { core, install, args, start, worker, baseline, requests } = await setup(t);
    await start(install).end();
    await worker({ TEST_VALUE: undefined }).end(75);
    await core.stop();
    assert.match(await worker().end(76), /no herdr-core socket/);
    await core.listen();
    const missing = start(["run", ...args], { TEST_VALUE: undefined });
    assert.match(await missing.end(1), /No saved credential is accessible/);
    assert.ok(!missing.messages.includes("probe"));
    const foreground = start(["run", ...args]);
    await baseline();
    assert.match(await worker().end(77), /already uses/);
    foreground.child.kill("SIGINT");
    await foreground.end();
    requests.length = 0;
    const service = worker();
    await baseline();
    assert.match(await start(["run", ...args]).end(1), /already uses/);
    service.child.kill("SIGTERM");
    assert.match(await service.end(), /collection stopped/);
  },
);

test(
  "permanent failures reject settings, invalid credentials, generation, data and lost approval",
  options,
  async (t) => {
    const { core, install, start, worker, baseline, directory, requests } = await setup(t);
    await start(install).end();
    await worker({ TEST_VALUE: PLANTED }).end(68);
    await worker({ TEST_VALUE: "A".repeat(101) }).end(75);
    await worker({ DEVWS_HERDR_SERVICE: PLANTED }).end(64);
    await worker({
      DEVWS_HERDR_SERVICE: Buffer.from(
        JSON.stringify([
          process.execPath,
          cli,
          "https://127.0.0.1",
          id,
          directory,
          core.endpoint,
          "extra",
        ]),
      ).toString("base64url"),
    }).end(64);
    core.hello.generation = 2;
    assert.match(await worker().end(65), /unsupported protocol generation/);
    core.hello.generation = 1;
    core.terminals = [row(PLANTED)];
    assert.match(await worker().end(65), /unknown state/);
    core.terminals = [{ address: PLANTED }];
    assert.match(await worker().end(65), /shape/);
    assert.deepEqual(requests, []);
    core.terminals = [row("working")];
    const service = worker();
    await baseline();
    await until(() => service.messages.includes("idle"));
    const local = new HerdrLocalState(directory, Date.now, {}, "herdr-core");
    const other = local.approve({ endpoint: core.endpoint, scope: "session" });
    core.event("status");
    assert.match(await service.end(67), /lost its approval/);
    assert.deepEqual(local.approval(), other);
  },
);

for (const status of [401, 403]) {
  test(
    `HTTP ${status} ends collection at startup and after a successful upload`,
    options,
    async (t) => {
      const { core, install, start, worker, baseline, intake, requests, queue, args } =
        await setup(t);
      await start(install).end();
      intake.status = status;
      const code = status === 401 ? 66 : 79;
      const message =
        status === 401 ? /uploads stopped/ : /server or a protection before it refused the request/;
      assert.match(await worker().end(code), message);
      assert.ok(!existsSync(queue));
      intake.status = 204;
      const service = worker();
      await baseline();
      await until(() => service.messages.includes("idle"));
      intake.status = status;
      core.terminals = [row("blocked")];
      core.event("status");
      assert.match(await service.end(code), message);
      assert.equal(requests.at(-1)?.kind, "observations");
      assert.ok(!existsSync(queue));
      const terminal = start(["run", ...args]);
      await until(() => terminal.text().includes("uploads stopped"));
      terminal.child.kill("SIGINT");
      assert.match(await terminal.end(), /collection stopped/);
    },
  );
}

test(
  "SIGTERM aborts an upload, clears the queue and starts the next login with a fresh baseline",
  options,
  async (t) => {
    const { core, install, start, worker, baseline, requests, intake, queue } = await setup(t);
    await start(install).end();
    intake.status = -1;
    const service = worker();
    await until(() => requests.some((r) => r.kind === "baseline"));
    assert.equal(requests[0]!.kind, "baseline");
    assert.match(readFileSync(queue, "utf8"), /working/);
    service.child.kill("SIGTERM");
    assert.match(await service.end(), /collection stopped/);
    assert.ok(!existsSync(queue));
    intake.status = 204;
    core.terminals = [row("done")];
    const next = worker();
    const fresh = await baseline();
    assert.ok(fresh.gapBeforeBaseline);
    assert.notEqual(fresh.streamId, requests[0]!.streamId);
    assert.equal(fresh.observations[0]!.status, "done");
    next.child.kill("SIGKILL");
    await once(next.child, "close");
    requests.length = 0;
    core.terminals = [row("blocked")];
    const rebooted = worker();
    const reboot = await baseline();
    assert.ok(reboot.gapBeforeBaseline);
    assert.notEqual(reboot.streamId, fresh.streamId);
    assert.equal(reboot.observations[0]!.status, "blocked");
    rebooted.child.kill("SIGTERM");
    await rebooted.end();
  },
);

test(
  "network recovery and suspend give fresh readings without a private journal entry",
  options,
  async (t) => {
    const { core, install, start, worker, baseline, requests, intake } = await setup(t);
    await start(install).end();
    intake.status = 0;
    const service = worker();
    await until(() => requests.some((r) => r.kind === "baseline"));
    intake.status = 204;
    const first = await baseline();
    await until(() => service.messages.includes("idle"));
    service.child.send("resume");
    await until(() => service.messages.includes("resumed"));
    core.terminals = [row("done")];
    core.event("status", { title: PLANTED });
    await until(() => requests.some((r) => r.kind === "baseline" && r.streamId !== first.streamId));
    const resumed = await baseline();
    assert.ok(resumed.gapBeforeBaseline);
    assert.equal(resumed.observations[0]!.status, "done");
    service.child.kill("SIGKILL");
    await once(service.child, "close");
    assert.equal(service.text(), "Reading herdr-core on this machine.\n");
    for (const line of core.lines) {
      const request = JSON.parse(line);
      assert.ok(["hello", "events.subscribe", "terminal.list"].includes(request.method));
      assert.deepEqual(request.params, {});
    }
  },
);

test(
  "unit checks reject unsafe parents, unsafe executable paths and changes during a command",
  options,
  async (t) => {
    const { home, config, path, install, start, contents, settings, command } = await setup(t);
    assert.match(await start(install, { XDG_CONFIG_HOME: "relative" }).end(1), /unsafe/);
    mkdirSync(config, { mode: 0o700 });
    for (const [name, target, reason] of [
      ["loop", "loop", /link loop/],
      ["broken", "missing", /target is missing/],
    ] as const) {
      const link = join(home, name);
      symlinkSync(target, link);
      const message = await start(install, { XDG_CONFIG_HOME: link }).end(1);
      assert.match(message, reason);
      assert.ok(message.includes(link));
      for (const action of ["remove", "stop"])
        assert.match(
          await command(action, {
            XDG_CONFIG_HOME: link,
            TEST_FAIL: "stop",
            TEST_FRAGMENT: "",
            TEST_INFO: "ActiveState=inactive",
          }).end(1),
          reason,
        );
    }
    chmodSync(config, 0o777);
    await start(install).end(1);
    chmodSync(config, 0o700);
    const alias = join(home, "link");
    symlinkSync(config, alias);
    await start(install, { XDG_CONFIG_HOME: alias }).end();
    chmodSync(config, 0o777);
    assert.match(await start(install, { XDG_CONFIG_HOME: alias }).end(1), /unsafe/);
    chmodSync(config, 0o700);
    await start(install).end();
    const original = contents();
    const encoded = settings();
    for (const bad of ["$", "%", "'", '"', "\\", "\n", ";"]) {
      const values = JSON.parse(Buffer.from(encoded, "base64url").toString());
      const moved = join(home, "node" + bad);
      const updated = original.replace(values[0], moved);
      values[0] = moved;
      writeFileSync(
        path,
        updated.replace(encoded, Buffer.from(JSON.stringify(values)).toString("base64url")),
      );
      assert.match(await command("start").end(1), /unsafe/);
    }
    writeFileSync(path, original + " ".repeat(33000));
    await command("start").end(1);
    writeFileSync(path, original);
    assert.match(await start(install, { TEST_EDIT: "stop" }).end(1), /unsafe/);
    assert.ok(contents().endsWith("# edited\n"));
    assert.match(await start(install, { TEST_REMOVE: "stop" }).end(1), /unsafe/);
    assert.ok(!existsSync(path));
    await start(install).end();
    assert.match(
      await command("remove", { TEST_REMOVE: "disable" }).end(1),
      /unit file is missing/,
    );
  },
);

test("local state failure on SIGTERM has a retry code", options, async (t) => {
  const { install, start, worker, baseline, directory } = await setup(t);
  await start(install).end();
  const service = worker();
  await baseline();
  await until(() => service.messages.includes("idle"));
  chmodSync(directory, 0o755);
  service.child.kill("SIGTERM");
  await service.end(78);
});

test(
  "stop, status and disable work without a recognized file or a directory",
  options,
  async (t) => {
    const { command, path, calls, home } = await setup(t);
    for (const file of ["missing directory", "missing unit", "foreign", "link"]) {
      if (file === "missing unit") mkdirSync(dirname(path), { recursive: true });
      if (file === "foreign") writeFileSync(path, "foreign", { mode: 0o600 });
      if (file === "link") {
        unlinkSync(path);
        symlinkSync(home, path);
      }
      assert.match(await command("status").end(), /Running/);
      assert.match(await command("stop").end(), /Stopped collection/);
      assert.match(
        await command("status", { TEST_INFO: "ActiveState=inactive\nExecMainStatus=75" }).end(),
        /Stopped/,
      );
      assert.match(
        await command("remove").end(1),
        /stopped and disabled.*devws-herdr-core.service.*systemctl --user disable --now devws-herdr-core.service/,
      );
      assert.deepEqual(calls().slice(-6), ["show", "stop", "show", "stop", "show", "disable"]);
    }
    await command("remove", { TEST_FAIL: "stop" }).end(1);
    assert.deepEqual(calls().slice(-3), ["stop", "show", "disable"]);
    await command("stop", { TEST_NO_MANAGER: "yes" }).end(1);
    await command("stop", {
      TEST_NO_MANAGER: "yes",
      NODE_ENV: undefined,
      NODE_TEST_CONTEXT: "child",
    }).end(1);
  },
);

test("older units, edited units, global policy and a failed replacement", options, async (t) => {
  const { install, path, start, command, calls, contents } = await setup(t);
  const policy = { TEST_INFO: "DropInPaths=/one/service.d/a.conf /two/service.d/b.conf" };
  await start(install, policy).end();
  await command("start", policy).end();
  const original = contents();
  const old = original
    .replace("StartLimitIntervalSec=0\n", "")
    .replace("# Format=1\n", "")
    .replace(
      /Restart=.*\nRestartPrevent.*\nRestartForce.*\n/,
      "Restart=no\nRestartForceExitStatus=75 76 77\n",
    );
  writeFileSync(path, old);
  const before = calls().length;
  assert.match(
    await start(install, { TEST_DISK: "yes" }).end(1),
    /Installation failed. Running.*free space.*Repeat install/,
  );
  assert.equal(contents(), old);
  assert.ok(!calls().slice(before).includes("stop"));
  assert.deepEqual(readdirSync(dirname(path)), [unit]);
  assert.match(await start(install, policy).end(), /including your edits/);
  assert.equal(contents(), original);
  writeFileSync(path, original + "# edited\n");
  assert.match(await start(install, {}, "no\n").end(1), /including your edits/);
  assert.equal(contents(), original + "# edited\n");
  await start(install).end();
  assert.equal(contents(), original);
  writeFileSync(path, old);
  await command("remove", { TEST_INFO: "DropInPaths=/unit.service.d/custom.conf" }).end();
  assert.ok(!existsSync(path));
  assert.match(await command("start").end(1), /not installed/);
});

test("unattended lookup accepts unlocked matches and a silent unlock", options, async (t) => {
  const { install, start, worker } = await setup(t);
  await start(install).end();
  for (const [TEST_PROBE, TEST_UNLOCK, TEST_PATHS] of [
    ['aoao 1 "/' + "a".repeat(100) + '" 0'],
    ['aoao 1 "/one" 1 "/locked"'],
    ['aoao 2 "/one" "/two" 0'],
    ['aoao 0 1 "/locked"', 'aoo 1 "/locked" "/"'],
    ['aoao 0 2 "/locked" "/key_1/item2"', 'aoo 1 "/key_1/item2" "/"', "2 /locked /key_1/item2"],
  ]) {
    const service = worker({ TEST_PROBE, TEST_UNLOCK, TEST_PATHS, TEST_VALUE: PLANTED });
    await service.end(68);
    assert.ok(service.messages.includes("probe"));
    assert.equal(service.messages.includes("unlock"), !!TEST_UNLOCK);
    assert.ok(service.messages.includes("lookup"));
  }
});

test(
  "missing, locked and unreadable keyring answers do not open a prompt or start lookup",
  options,
  async (t) => {
    const { install, start, worker } = await setup(t);
    await start(install).end();
    for (const TEST_PROBE of [
      "aoao 0 0",
      "unavailable",
      'bad 1 "/one" 0',
      PLANTED,
      "",
      'aoao 1 "/one" 0 extra',
      'aoao 1 "/one" 1',
      'aoao 0 1 "/a//b"',
      'aoao 0 1 "/a/"',
      'aoao 0 1 "/a-b"',
      'aoao 0 1 "relative"',
      'aoao 0 1 "/"',
      'aoao 0 1 "--help"',
      "aoao 0 9" + ' "/locked"'.repeat(9),
      'aoao 1 "/one" 1 "/bad-path"',
      'aoao 0 1 "/locked" extra',
      'aoao 2 "/one" 0',
    ]) {
      const service = worker({ TEST_PROBE });
      await service.end(75);
      assert.deepEqual(service.messages, ["probe"]);
    }
    for (const TEST_UNLOCK of [
      'aoo 0 "/prompt"',
      'aoo 0 "/"',
      'aoo 1 "/other" "/"',
      'aoo 1 "/locked" "/prompt"',
      'aoo 1 "/locked" "/" extra',
      'bad 1 "/locked" "/"',
      PLANTED,
      "unavailable",
    ]) {
      const service = worker({ TEST_PROBE: 'aoao 0 1 "/locked"', TEST_UNLOCK });
      await service.end(75);
      assert.deepEqual(service.messages, ["probe", "unlock"]);
    }
    await worker({ DBUS_SESSION_BUS_ADDRESS: undefined }).end(75);
  },
);

test(
  "a stop after helper exit or directly before start never begins collection",
  options,
  async (t) => {
    const { install, start, worker, directory, core, queue, args } = await setup(t);
    await start(install).end();
    const local = new HerdrLocalState(directory, Date.now, {}, "herdr-core");
    for (const terminal of [false, true]) {
      for (const extra of [{ TEST_WAIT: "exited" }, { TEST_BEFORE_START: "yes" }]) {
        const approval = local.approve({ endpoint: core.endpoint, scope: "session" });
        local.queue(approval, [{ kind: "gap" }]);
        const run = terminal ? start(["run", ...args], extra) : worker(extra);
        if (extra.TEST_WAIT) {
          await until(() => run.messages.includes("exited"));
          run.child.kill(terminal ? "SIGINT" : "SIGTERM");
        }
        await run.end();
        assert.equal(local.approval(), undefined);
        assert.ok(!existsSync(queue));
        assert.deepEqual(core.lines, []);
      }
    }
  },
);

test("a stop during lookup preserves a terminal run and a changed approval", options, async (t) => {
  const { install, start, worker, directory, core, queue, args, baseline } = await setup(t);
  await start(install).end();
  const local = new HerdrLocalState(directory, Date.now, {}, "herdr-core");
  const owner = start(["run", ...args]);
  await baseline();
  await until(() => owner.messages.includes("idle"));
  const approval = local.approval();
  const before = readFileSync(queue);
  for (const terminal of [false, true]) {
    const extra = { TEST_WAIT: "lookup" };
    const run = terminal ? start(["run", ...args], extra) : worker(extra);
    await until(() => run.messages.includes("lookup"));
    run.child.kill(terminal ? "SIGINT" : "SIGTERM");
    await run.end();
    assert.deepEqual(local.approval(), approval);
    assert.deepEqual(readFileSync(queue), before);
  }
  owner.child.kill("SIGINT");
  await owner.end();
  const saved = local.approve({ endpoint: core.endpoint, scope: "session" });
  local.queue(saved, [{ kind: "gap" }]);
  const changed = worker({ TEST_WAIT: "lookup", TEST_LOST: "yes" });
  await until(() => changed.messages.includes("lookup"));
  changed.child.kill("SIGTERM");
  await changed.end();
  assert.ok(changed.messages.includes("changed"));
  assert.deepEqual(local.approval(), saved);
  assert.ok(existsSync(queue));
});

test(
  "a failed journal write or an uncaught error ends privately with a retry",
  options,
  async (t) => {
    const { install, start, worker } = await setup(t);
    await start(install).end();
    const closed = worker();
    closed.child.stdout!.destroy();
    await closed.end(78);
    const stopped = worker();
    await until(() => stopped.messages.includes("idle"));
    stopped.child.stdout!.destroy();
    stopped.child.kill("SIGTERM");
    await stopped.end();
    const failure = worker({ TEST_UNCAUGHT: "yes" });
    await until(() => failure.messages.includes("idle"));
    failure.child.send("throw");
    await failure.end(78);
  },
);

test(
  "SIGTERM during keyring access cancels the helper and clears old state",
  options,
  async (t) => {
    const { install, start, worker, directory, core, queue, args } = await setup(t);
    await start(install).end();
    const local = new HerdrLocalState(directory, Date.now, {}, "herdr-core");
    for (const phase of ["probe", "unlock", "lookup", "terminal"]) {
      const approval = local.approve({ endpoint: core.endpoint, scope: "session" });
      local.queue(approval, [{ kind: "gap" }]);
      assert.ok(existsSync(queue));
      const service =
        phase === "terminal"
          ? start(["run", ...args], { TEST_WAIT: "lookup" })
          : worker({
              TEST_WAIT: phase,
              TEST_PROBE: phase === "unlock" ? 'aoao 0 1 "/locked"' : undefined,
            });
      await until(() => service.messages.includes(phase === "terminal" ? "lookup" : phase));
      service.child.kill("SIGTERM");
      await service.end();
      assert.ok(service.messages.includes("cancelled"));
      assert.equal(local.approval(), undefined);
      assert.ok(!existsSync(queue));
      assert.deepEqual(core.lines, []);
    }
    const failed = worker({ TEST_WAIT: "probe", TEST_LOCK: "yes" });
    await until(() => failed.messages.includes("probe"));
    failed.child.kill("SIGTERM");
    await failed.end(78);
    unlinkSync(join(directory, "consent.json"));
    const empty = worker({ TEST_WAIT: "probe" });
    await until(() => empty.messages.includes("probe"));
    empty.child.kill("SIGTERM");
    await empty.end();
    assert.ok(existsSync(join(directory, "consent.json")));
    const other = local.approve({ endpoint: join(directory, "other"), scope: "session" });
    const stopped = worker({ TEST_WAIT: "lookup" });
    await until(() => stopped.messages.includes("lookup"));
    stopped.child.kill("SIGINT");
    await stopped.end();
    assert.deepEqual(local.approval(), other);
    unlinkSync(join(directory, "consent.json"));
    const legacy = new HerdrLocalState(directory, Date.now, {});
    const saved = legacy.approve({ endpoint: core.endpoint, scope: "session" });
    const terminal = start(["run", ...args], { TEST_WAIT: "lookup" });
    await until(() => terminal.messages.includes("lookup"));
    terminal.child.kill("SIGINT");
    await terminal.end();
    assert.deepEqual(legacy.approval(), saved);
  },
);

test(
  "state, lock and socket errors retry, excess agents and lost approval on stop do not",
  options,
  async (t) => {
    const { install, start, worker, directory, core, baseline } = await setup(t);
    await start(install).end();
    await worker({ TEST_DISK: "yes" }).end(78);
    const local = new HerdrLocalState(directory, Date.now, {}, "herdr-core");
    local.approve({ endpoint: core.endpoint, scope: "session" });
    await worker({ TEST_LOCK: "yes" }).end(78);
    chmodSync(dirname(core.endpoint), 0o755);
    await worker().end(78);
    chmodSync(dirname(core.endpoint), 0o700);
    core.terminals = Array.from({ length: 257 }, (_, i) =>
      agent(address(i + 1), "working", "pi", process.pid),
    );
    assert.match(await worker().end(65), /256 agents/);
    core.terminals = [row("done")];
    const service = worker();
    await baseline();
    await until(() => service.messages.includes("idle"));
    const other = local.approve({ endpoint: core.endpoint, scope: "session" });
    service.child.kill("SIGTERM");
    assert.match(await service.end(67), /lost its approval/);
    assert.deepEqual(local.approval(), other);
  },
);

test("an inactive unit can be repaired or removed after stop fails", options, async (t) => {
  const { install, path, command, start, contents, calls, home } = await setup(t);
  const missing = { TEST_FAIL: "stop", TEST_FRAGMENT: "", TEST_INFO: "ActiveState=inactive" };
  const removed = await command("remove", { ...missing, TEST_FAIL: "stop disable" }).end();
  assert.match(removed, /not installed/);
  assert.doesNotMatch(removed, /stop failed|disable failed|Repeat the command/i);
  for (const action of ["stop", "remove"]) {
    assert.match(await command(action, missing).end(), /not installed/);
  }
  await start(install).end();
  const original = contents();
  const damaged = original.replace(/^ExecStart=.*$/m, "");
  writeFileSync(path, damaged);
  await start(install, { ...missing, TEST_RELOAD: path }).end();
  assert.equal(contents(), original);
  writeFileSync(path, damaged);
  await start(install, { TEST_FAIL: "stop", TEST_INFO: "ActiveState=failed" }).end();
  assert.equal(contents(), original);
  for (const state of ["active", "deactivating", "activating", "unknown"]) {
    const extra = { TEST_FAIL: "stop", TEST_INFO: "ActiveState=" + state };
    const refusal = await command("remove", extra).end(1);
    assert.ok(refusal.includes(path));
    assert.match(refusal, /stop failed.*systemctl --user status/);
    assert.equal(contents(), original);
  }
  await start(install, { TEST_FAIL: "stop" }).end(1);
  assert.equal(contents(), original);
  await command("start", missing).end(1);
  assert.match(await start(install, missing).end(1), /did not load/);
  const both = await command("remove", { TEST_FAIL: "stop disable" }).end(1);
  assert.match(both, /stop failed.*disable failed/);
  assert.equal(contents(), original);
  for (const failure of ["show", "stop show"]) {
    const error = await command("remove", { TEST_FAIL: failure }).end(1);
    assert.ok(error.includes(path));
    assert.equal(calls().at(-1), "disable");
    assert.equal(contents(), original);
  }
  const elsewhere = join(home, "elsewhere", unit);
  const status = await command("status", { TEST_FRAGMENT: elsewhere }).end();
  assert.ok(status.includes(path) && status.includes(elsewhere));
  assert.match(status, /Running.*XDG_CONFIG_HOME/);
  const running = await command("remove", { TEST_FRAGMENT: elsewhere, TEST_FAIL: "stop" }).end(1);
  assert.match(running, /stop failed.*loaded another/);
  assert.doesNotMatch(running, /stopped and disabled/);
  const mismatch = await command("remove", { TEST_FRAGMENT: elsewhere }).end(1);
  assert.ok(mismatch.includes(path) && mismatch.includes(elsewhere));
  assert.match(mismatch, /loaded another unit file.*XDG_CONFIG_HOME/);
  assert.doesNotMatch(mismatch, /Removed/);
  assert.equal(contents(), original);
  assert.equal(calls().at(-1), "disable");
  writeFileSync(path, "foreign");
  const refused = await command("remove", missing).end(1);
  assert.ok(refused.includes(path));
  assert.match(refused, /unrecognized.*delete it manually/);
  assert.equal(contents(), "foreign");
  writeFileSync(path, damaged);
  assert.match(await command("remove", missing).end(), /Removed/);
  assert.ok(!existsSync(path));
  writeFileSync(path, damaged, { mode: 0o600 });
  assert.match(await command("remove", { ...missing, TEST_FAIL: "stop disable" }).end(), /Removed/);
  assert.ok(!existsSync(path));
});

test(
  "install stops a loaded service after manual deletion and remove handles the missing file",
  options,
  async (t) => {
    const { install, start, path, calls, command } = await setup(t);
    assert.match(await start(["status"]).end(), /No installed service/);
    await start(install).end();
    assert.match(await start(["status"]).end(), /Legacy mode. No local approval/);
    unlinkSync(path);
    const before = calls().length;
    await start(install).end();
    assert.deepEqual(calls().slice(before), ["stop", "daemon-reload", "show", "enable", "start"]);
    unlinkSync(path);
    assert.match(
      await command("remove", { TEST_INFO: "ActiveState=inactive" }).end(),
      /not installed/,
    );
  },
);

test(
  "mode uses the installed login and distinguishes a stopped service and a lost map",
  options,
  async (t) => {
    const { directory, install, start, worker, server, core } = await setup(t);
    const explicit = ["status", "--state", directory];
    assert.match(await start(explicit).end(), /No recorded mode/);
    assert.equal(existsSync(directory), false);
    await start(install).end();
    const state = new HerdrLocalState(directory, Date.now, {}, "herdr-core");
    const binding = bindingFor(server.origin, id);
    const marker = Sessions.approve(state, binding, "herdr-core");
    const approval = state.approve({ endpoint: core.endpoint, scope: "session" });
    new Sessions(state, binding, "herdr-core", marker).mode(approval, "durable");
    const login = { TEST_VALUE: "b2." + marker + "." + "A".repeat(43) };
    assert.match(await start(["status"], login).end(), /^Durable mode. Local approval/);
    for (const command of [["status"], explicit]) {
      const plain = await start(command).end();
      assert.match(plain, /Legacy mode. No local approval/);
      assert.doesNotMatch(plain, /support confirmed/);
      assert.match(
        await start(command, { ...login, TEST_INFO: "ActiveState=inactive" }).end(),
        /Last recorded mode.*Durable/,
      );
    }
    unlinkSync(join(directory, "sessions.json"));
    assert.match(await worker(login).end(69), /Enroll a new device/);
  },
);
