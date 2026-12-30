import { fork } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  HERDR_INTAKE_PATH,
  HERDR_MAX_BODY_BYTES,
  HerdrCredential,
  HerdrSubmissionInput,
} from "@devws/contracts/herdr-values";
import { PrismaPg } from "@prisma/adapter-pg";
import { after } from "next/server";
import { Client } from "pg";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { POST as intake } from "@/app/api/v1/herdr/intake/route";
import { DELETE as revoke } from "@/app/api/v1/workspaces/[id]/herdr-devices/[deviceId]/route";
import { GET as list, POST as enroll } from "@/app/api/v1/workspaces/[id]/herdr-devices/route";
import { PrismaClient } from "@/generated/prisma/client";
import * as database from "@/lib/db";
import { getDb, poolConfig } from "@/lib/db";
import * as history from "@/modules/herdr/history-store";
import provider from "../../../cli/src/fixtures/herdr-0.9.5.json";
import { syntheticHttps } from "../../../cli/src/fixtures/herdr-https";
import { fakeHerdr, reply } from "../../../cli/src/fixtures/herdr-server";
import { assertConnectedToTestDatabase, databaseIdentity } from "../../prisma/db-target-guard";
import { installHerdrReceiptClock } from "../fixtures/herdr-receipt-clock";
import { BASE_URL } from "../setup/auth-request";
import { resetTestDatabase } from "../setup/reset-db";
import { createSignedInUser, createTeamWorkspace } from "../setup/users";

vi.mock("next/server", { spy: true });

const db = getDb();
const timestamp = (offset = 0, reference = Date.now()) =>
  new Date(reference + offset).toISOString();
let cookie: string;
let workspace: string;

beforeEach(async () => {
  await resetTestDatabase(db);
  const owner = await createSignedInUser(db, "herdr-owner@example.com");
  cookie = owner.cookie;
  workspace = (await db.workspace.findFirstOrThrow({ where: { ownerId: owner.userId } })).id;
});

function browser(method: string, session = cookie, origin = BASE_URL, workspaceId = workspace) {
  return new Request(`${BASE_URL}/api/v1/workspaces/${workspaceId}/herdr-devices`, {
    method,
    headers: { cookie: session, origin, "content-type": "application/json" },
    body: method === "GET" ? undefined : JSON.stringify(method === "POST" ? { enroll: true } : {}),
  });
}

function context(id = workspace, deviceId?: string) {
  return { params: Promise.resolve({ id, deviceId }) };
}

async function device(session = cookie, workspaceId = workspace) {
  const response = await enroll(
    browser("POST", session, BASE_URL, workspaceId),
    context(workspaceId),
  );
  expect(response.status).toBe(201);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return (await response.json()).data as { id: string; credential: string };
}

function request(credential: string, body: unknown, headers: HeadersInit = {}) {
  return new Request(`${BASE_URL}/api/v1/herdr/intake`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${credential}`,
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function baseline(
  offset = 0,
  streamId: string = randomUUID(),
  reference = Date.now(),
): Extract<HerdrSubmissionInput, { kind: "baseline" }> {
  const sentAt = timestamp(offset, reference);
  return {
    version: 1,
    submissionId: randomUUID(),
    streamId,
    sequence: 0,
    sentAt,
    kind: "baseline",
    gapBeforeBaseline: false,
    observations: [
      {
        provider: "herdr",
        agentSessionId: randomUUID(),
        observationId: randomUUID(),
        observedAt: sentAt,
        agentType: "codex",
        status: "working",
        order: 1,
      },
    ],
  };
}

function signal(
  stream: { streamId: string },
  sequence: number,
  kind: "gap" | "heartbeat" = "heartbeat",
  reference = Date.now(),
) {
  return {
    version: 1,
    submissionId: randomUUID(),
    streamId: stream.streamId,
    sequence,
    kind,
    sentAt: timestamp(0, reference),
  };
}

async function controlledReceiptIntake() {
  const testUrl = process.env.TEST_DATABASE_URL!;
  if (!["localhost", "127.0.0.1", "::1"].includes(databaseIdentity(testUrl).host)) {
    throw new Error("Herdr receipt tests require an isolated loopback PostgreSQL cluster.");
  }
  const operator = new Client(poolConfig(testUrl));
  await operator.connect();
  const original = await installHerdrReceiptClock(operator, testUrl).finally(() => operator.end());
  onTestFinished(async () => {
    await db.$executeRawUnsafe(original);
  });
  const client = new PrismaClient({ adapter: new PrismaPg({ ...poolConfig(testUrl), max: 1 }) });
  onTestFinished(() => client.$disconnect());
  return async (receivedAt: string, input: Request) => {
    await client.$queryRaw`SELECT set_config('herdr_test.received_at', ${receivedAt}, false)`;
    const connection = vi.spyOn(database, "getDb").mockReturnValue(client);
    try {
      return await intake(input);
    } finally {
      connection.mockRestore();
      await client.$queryRaw`SELECT set_config('herdr_test.received_at', '', false)`;
    }
  };
}

it.each([false, true])(
  "recovers a confirmed state after a failed hook heartbeat (heartbeat saved: %s)",
  async (saved) => {
    const { credential, id } = await device();
    const fake = await fakeHerdr({ after: onTestFinished });
    const agent = provider.inventory.result.agents[0]!;
    const submissions: { input: HerdrSubmissionInput; status: number }[] = [];
    const directory = dirname(fake.endpoint);
    const { cert, origin } = await syntheticHttps(
      { after: onTestFinished },
      directory,
      async (req, res) => {
        if (req.url !== HERDR_INTAKE_PATH || req.method !== "POST") {
          res.writeHead(404).end();
          return;
        }
        try {
          req.setEncoding("utf8");
          let body = "";
          for await (const chunk of req) body += chunk;
          const input = HerdrSubmissionInput.parse(JSON.parse(body));
          const failed = input.kind === "heartbeat" && input.sequence === 2;
          const status =
            failed && !saved
              ? 503
              : (
                  await intake(
                    request("", body, { authorization: req.headers.authorization ?? "" }),
                  )
                ).status;
          submissions.push({ input, status });
          res.writeHead(failed ? 503 : status).end();
        } catch {
          res.writeHead(500).end();
        }
      },
    );
    const child = fork(
      fileURLToPath(
        new URL("../../../cli/src/fixtures/herdr-delivery-process.ts", import.meta.url),
      ),
      [join(directory, "state"), fake.endpoint, "--hooks"],
      {
        execArgv: [],
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        env: { NODE_ENV: "test", NODE_EXTRA_CA_CERTS: cert },
      },
    );
    onTestFinished(async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      child.kill();
      await exited;
    });
    const childTimeout = 10_000;
    const send = async (value: string | Record<string, string>) => {
      const response = once(child, "message", { signal: AbortSignal.timeout(childTimeout) });
      child.send(value);
      return (await response)[0];
    };
    expect(await send({ server: origin, deviceId: id, credential })).toBe("started");
    const call = async (index: number, method: string) => {
      await vi.waitFor(() => expect(fake.calls.length).toBeGreaterThan(index), {
        timeout: childTimeout,
      });
      const current = fake.calls[index]!;
      expect(current.request.method).toBe(method);
      return current;
    };
    const waitForSubmissions = (count: number) =>
      vi.waitFor(() => expect(submissions.length).toBeGreaterThanOrEqual(count), {
        timeout: childTimeout,
      });
    const ack = { type: "subscription_started" };
    const inventory = { type: "agent_list", agents: [agent] };
    reply(await call(0, "ping"), provider.ping.result);
    reply(await call(1, "events.subscribe"), ack, true);
    reply(await call(2, "agent.list"), inventory);
    const statusStream = await call(3, "events.subscribe");
    reply(statusStream, ack, true);
    reply(await call(4, "agent.list"), inventory);
    await waitForSubmissions(2);
    const first = submissions[0]!.input;
    if (first.kind !== "baseline") throw new Error("Missing baseline");
    expect(first.observations[0]!.status).toBe("working");
    expect(submissions[1]).toMatchObject({ input: { sequence: 1 }, status: 204 });
    // The intake can record heartbeat 1 before the child reads its response.
    await vi.waitFor(
      async () => {
        if (submissions.length === 2) {
          expect(
            await send({
              kind: "agent_observed",
              agentSessionId: first.observations[0]!.agentSessionId,
              status: "blocked",
            }),
          ).toBe("unavailable");
        }
        expect(submissions).toHaveLength(3);
      },
      { timeout: childTimeout },
    );
    expect(submissions[2]).toMatchObject({
      input: { kind: "heartbeat", sequence: 2, streamId: first.streamId },
      status: saved ? 204 : 503,
    });
    expect(fake.calls).toHaveLength(5);

    const update = (agentStatus: string) =>
      statusStream.socket.write(
        JSON.stringify({
          event: "pane.agent_status_changed",
          data: {
            pane_id: agent.pane_id,
            workspace_id: agent.workspace_id,
            agent_status: agentStatus,
          },
        }) + "\n",
      );
    update("blocked");
    reply(await call(5, "agent.list"), {
      ...inventory,
      agents: [{ ...agent, agent_status: "blocked" }],
    });
    await waitForSubmissions(4);
    expect(submissions[3]).toMatchObject({
      input: {
        kind: "baseline",
        sequence: 0,
        gapBeforeBaseline: true,
        observations: [{ status: "blocked" }],
      },
      status: 204,
    });
    const recovered = submissions[3]!.input;
    expect(recovered.streamId).not.toBe(first.streamId);
    await waitForSubmissions(5);
    expect(submissions[4]).toMatchObject({
      input: { kind: "heartbeat", sequence: 1, streamId: recovered.streamId },
      status: 204,
    });
    update("working");
    reply(await call(6, "agent.list"), inventory);
    await waitForSubmissions(6);
    expect(submissions[5]).toMatchObject({
      input: {
        kind: "observations",
        sequence: 2,
        streamId: recovered.streamId,
        observations: [{ status: "working" }],
      },
      status: 204,
    });
    expect(await send("stop")).toBe("stopped");
    const exited = once(child, "exit", { signal: AbortSignal.timeout(childTimeout) });
    child.disconnect();
    expect(await exited).toEqual([0, null]);
  },
);

it("limits browser actions to the Personal owner and exposes the credential only on issuance", async () => {
  const outsider = await createSignedInUser(db, "herdr-outsider@example.com");
  const owner = await db.workspace.findUniqueOrThrow({ where: { id: workspace } });
  const team = await createTeamWorkspace(db, owner.ownerId);
  expect((await enroll(browser("POST", ""), context())).status).toBe(401);
  expect((await enroll(browser("POST", cookie, "https://invalid.example"), context())).status).toBe(
    403,
  );
  expect((await enroll(browser("POST"), context(team))).status).toBe(404);
  expect((await enroll(browser("POST", outsider.cookie), context())).status).toBe(404);
  const first = await device();
  const second = await device();
  expect(HerdrCredential.safeParse(first.credential).success).toBe(true);
  expect(first.credential.split(".")[1] === first.id).toBe(true);
  const stored = await db.herdrDevice.findUniqueOrThrow({ where: { id: first.id } });
  const digest = createHash("sha256").update(first.credential.split(".")[2]!).digest("hex");
  expect(Buffer.from(stored.credentialDigest).toString("hex")).toBe(digest);

  const response = await list(browser("GET"), context());
  expect(response.headers.get("cache-control")).toBe("no-store");
  const raw = await response.text();
  expect(raw.includes(first.credential) || raw.includes(digest)).toBe(false);
  expect(Object.keys(JSON.parse(raw).data[0]).sort()).toEqual([
    "createdAt",
    "id",
    "name",
    "revokedAt",
  ]);
  expect((await list(browser("GET", outsider.cookie), context())).status).toBe(404);
  expect(
    (await revoke(browser("DELETE", outsider.cookie), context(workspace, first.id))).status,
  ).toBe(404);

  const bearer = new Request(`${BASE_URL}/api/v1/workspaces/${workspace}/herdr-devices`, {
    headers: { authorization: `Bearer ${first.credential}` },
  });
  expect((await list(bearer, context())).status).toBe(401);
  const crossed = `herdr1.${second.id}.${first.credential.split(".")[2]}`;
  expect((await intake(request(crossed, baseline()))).status).toBe(401);
  expect(
    (await intake(request(first.credential, { ...baseline(), deviceId: second.id }))).status,
  ).toBe(400);
  const unsafe = "SYNTHETIC_UNALLOWLISTED";
  const rejected = await intake(request(first.credential, { ...baseline(), [unsafe]: unsafe }));
  expect(rejected.status).toBe(400);
  const errorBody = await rejected.text();
  expect(errorBody.includes(unsafe) || errorBody.includes(first.credential)).toBe(false);
  expect((await intake(request(first.credential, baseline(), { cookie }))).status).toBe(401);
});

it("schedules history only after a new baseline and keeps the answer on save failure", async () => {
  const { id, credential } = await device();
  const base = baseline(-1000);
  const schedule = vi.mocked(after).mockImplementation(() => {});
  schedule.mockClear();
  const save = vi.spyOn(history, "saveFinishedDays").mockRejectedValue(new Error("PRIVATE_DETAIL"));
  const log = vi.spyOn(process.stdout, "write");
  try {
    const response = await intake(request(credential, base));
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
    expect(save).not.toHaveBeenCalled();
    expect(schedule).toHaveBeenCalledOnce();
    const task = schedule.mock.calls[0]![0];
    if (typeof task !== "function") throw new Error("Expected an after callback");
    await task();
    expect(save).toHaveBeenCalledWith(id, workspace);
    const output = JSON.stringify(log.mock.calls);
    expect(output).toContain("HERDR_HISTORY_SAVE_FAILED");
    for (const value of ["PRIVATE_DETAIL", id, workspace, credential])
      expect(output).not.toContain(value);

    expect((await intake(request(credential, base))).status).toBe(204);
    expect((await intake(request(credential, baseline(-2000)))).status).toBe(409);
    expect((await intake(request(credential, signal(base, 1)))).status).toBe(204);
    const reading = {
      ...base.observations[0]!,
      observationId: randomUUID(),
      observedAt: timestamp(),
    };
    expect(
      (
        await intake(
          request(credential, {
            ...signal(base, 2),
            kind: "observations",
            observations: [reading],
          }),
        )
      ).status,
    ).toBe(204);
    expect((await intake(request(credential, signal(base, 3, "gap")))).status).toBe(204);
    expect(schedule).toHaveBeenCalledOnce();
    expect(await db.herdrSubmission.count()).toBe(4);

    schedule.mockImplementationOnce(() => {
      throw new Error("No request context");
    });
    expect((await intake(request(credential, baseline()))).status).toBe(204);
    expect(await db.herdrSubmission.count()).toBe(5);
  } finally {
    log.mockRestore();
    save.mockRestore();
    schedule.mockReset();
  }
});

it("serializes concurrent exact retries and conflicts and never refreshes freshness on replay", async () => {
  const { id, credential } = await device();
  const stream = baseline(-100);
  const responses = await Promise.all(
    Array.from({ length: 5 }, () => intake(request(credential, stream))),
  );
  expect(responses.map((response) => response.status)).toEqual([204, 204, 204, 204, 204]);
  expect(await db.herdrSubmission.count()).toBe(1);
  const heartbeat = signal(stream, 1);
  const conflict = { ...heartbeat, sentAt: timestamp(-20) };
  const racing = await Promise.all(
    [heartbeat, conflict].map((input) => intake(request(credential, input))),
  );
  expect(racing.map(({ status }) => status).sort()).toEqual([204, 409]);
  const accepted = await db.herdrDevice.findUniqueOrThrow({ where: { id } });
  expect(accepted.freshAt).toEqual(accepted.lastReceiptAt);
  expect(accepted.freshAt).not.toBeNull();
  const saved = racing[0]!.status === 204 ? heartbeat : conflict;
  const reordered = Object.fromEntries(Object.entries(saved).reverse());
  expect((await intake(request(credential, reordered))).status).toBe(204);
  expect((await intake(request(credential, signal(stream, 1)))).status).toBe(409);
  expect(
    (await intake(request(credential, { ...signal(stream, 2), sentAt: timestamp(-61_000) })))
      .status,
  ).toBe(409);
  expect(
    (await intake(request(credential, { ...signal(stream, 2), sentAt: timestamp(6_000) }))).status,
  ).toBe(409);
  expect((await db.herdrDevice.findUniqueOrThrow({ where: { id } })).freshAt).toEqual(
    accepted.freshAt,
  );
  expect(await db.herdrSubmission.count()).toBe(2);
});

it("reports the minimum baseline time without accepting a reading before coverage", async () => {
  const { id, credential } = await device();
  const other = await device();
  const reference = Date.now();
  const at = (offset = 0) => timestamp(offset, reference);
  const controlledIntake = await controlledReceiptIntake();
  const submit = (input: Request) => controlledIntake(at(), input);
  const stream = baseline(-7_000, randomUUID(), reference);
  expect((await submit(request(credential, stream))).status).toBe(204);
  const heartbeat = { ...signal(stream, 1, "heartbeat", reference), sentAt: at(-1_000) };
  expect((await submit(request(credential, heartbeat))).status).toBe(204);
  const before = await db.herdrDevice.findUniqueOrThrow({ where: { id } });
  const old = baseline(-4_000, randomUUID(), reference);
  old.observations[0]!.agentSessionId = stream.observations[0]!.agentSessionId;
  const header = "herdr-minimum-baseline-at";
  const optIn = { "herdr-baseline-bound": "1" };
  const denied = await submit(request(credential, old, optIn));
  expect(denied.status).toBe(409);
  expect(denied.headers.get(header)).toBe(heartbeat.sentAt);
  expect(await denied.json()).toMatchObject({ error: { code: "CONFLICT" } });
  expect(await db.herdrDevice.findUniqueOrThrow({ where: { id } })).toEqual(before);
  expect(await db.herdrSubmission.count({ where: { deviceId: id } })).toBe(2);
  const unauthorized = await submit(
    request(`herdr1.${id}.${other.credential.split(".")[2]}`, old, optIn),
  );
  expect(unauthorized.status).toBe(401);
  expect(unauthorized.headers.get(header)).toBeNull();
  expect((await submit(request(other.credential, old))).status).toBe(204);
  // An exact retry is acknowledged even though the old baseline is below the bound.
  expect((await submit(request(credential, stream, optIn))).status).toBe(204);
  const renewed = {
    ...old,
    sentAt: heartbeat.sentAt,
    gapBeforeBaseline: true,
    observations: [{ ...old.observations[0]!, observedAt: heartbeat.sentAt }],
  };
  expect((await submit(request(credential, renewed, optIn))).status).toBe(204);
  const sameTime = {
    ...baseline(0, randomUUID(), reference),
    sentAt: renewed.sentAt,
    observations: [],
  };
  const repeated = await submit(request(credential, sameTime, optIn));
  expect(repeated.status).toBe(409);
  expect(repeated.headers.get(header)).toBe(new Date(Date.parse(renewed.sentAt) + 1).toISOString());
  expect(
    (await submit(request(credential, signal(renewed, 1, "heartbeat", reference)))).status,
  ).toBe(204);
  const blocked = {
    ...signal(renewed, 2, "heartbeat", reference),
    kind: "observations",
    observations: [
      {
        ...renewed.observations[0]!,
        status: "blocked",
        observationId: randomUUID(),
        observedAt: at(1),
      },
    ],
  };
  blocked.sentAt = blocked.observations[0]!.observedAt;
  expect((await submit(request(credential, blocked))).status).toBe(204);
  const state = await db.herdrAgentState.findFirstOrThrow({ where: { deviceId: id } });
  expect(state.attentionReceiptId).not.toBeNull();
});

it.each([
  "legacy uninterrupted",
  "legacy restart",
  "acknowledged restart",
  "acknowledged rollback",
])("recovers a baseline bound before the next Blocked alert (%s)", async (scenario) => {
  const legacy = scenario.startsWith("legacy");
  const restart = scenario.endsWith("restart");
  const { id, credential } = await device();
  const reference = Date.now();
  const at = (offset: number) => timestamp(offset, reference);
  const submit = await controlledReceiptIntake();
  const previous = baseline(0, randomUUID(), reference);
  if (legacy) {
    expect((await submit(at(0), request(credential, previous))).status).toBe(204);
    const heartbeat = signal(previous, 1, "heartbeat", reference + 6_000);
    expect((await submit(at(6_000), request(credential, heartbeat))).status).toBe(204);
  }

  const fake = await fakeHerdr({ after: onTestFinished });
  const directory = dirname(fake.endpoint);
  const stateDir = join(directory, "state");
  let elapsed = legacy ? 7_000 : 0;
  const submissions: { input: HerdrSubmissionInput; status: number; minimum: string | null }[] = [];
  const { cert, origin } = await syntheticHttps(
    { after: onTestFinished },
    directory,
    async (req, res) => {
      try {
        expect(req.url).toBe(HERDR_INTAKE_PATH);
        req.setEncoding("utf8");
        let body = "";
        for await (const chunk of req) body += chunk;
        const input = HerdrSubmissionInput.parse(JSON.parse(body));
        const response = await submit(
          at(elapsed),
          request("", body, {
            authorization: req.headers.authorization ?? "",
            "herdr-baseline-bound": String(req.headers["herdr-baseline-bound"] ?? ""),
          }),
        );
        const minimum = response.headers.get("herdr-minimum-baseline-at");
        submissions.push({ input, status: response.status, minimum });
        res
          .writeHead(response.status, minimum ? { "herdr-minimum-baseline-at": minimum } : {})
          .end();
      } catch {
        res.writeHead(500).end();
      }
    },
  );
  const binding = createHash("sha256")
    .update(JSON.stringify([origin, id]))
    .digest("hex");
  await mkdir(stateDir, { mode: 0o700 });
  if (legacy) {
    await writeFile(
      join(stateDir, "delivery.json"),
      JSON.stringify({ binding, lastStart: reference }),
      { mode: 0o600 },
    );
  }
  const open = () => {
    const child = fork(
      fileURLToPath(
        new URL("../../../cli/src/fixtures/herdr-delivery-process.ts", import.meta.url),
      ),
      [stateDir, fake.endpoint, "--clock", String(reference)],
      {
        execArgv: [],
        stdio: ["ignore", "ignore", "ignore", "ipc"],
        env: { NODE_ENV: "test", NODE_EXTRA_CA_CERTS: cert },
      },
    );
    onTestFinished(async () => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      child.kill();
      await exited;
    });
    return child;
  };
  const childTimeout = 10_000;
  let child = open();
  const send = async (value: string | Record<string, string | number>) => {
    const response = once(child, "message", { signal: AbortSignal.timeout(childTimeout) });
    child.send(value);
    return (await response)[0];
  };
  const waits = (expected?: number) =>
    vi.waitFor(
      async () => {
        const result = await send({ kind: "clock" });
        expect(Array.isArray(result)).toBe(true);
        expect(result).not.toHaveLength(0);
        if (expected !== undefined) expect(result).toContain(expected);
        return result as number[];
      },
      { timeout: childTimeout },
    );
  const advance = async (ms: number, jump = 0) => {
    elapsed += ms;
    return send({ kind: "clock", advance: ms, jump });
  };
  let index = 0;
  const call = async (method: string) => {
    await vi.waitFor(() => expect(fake.calls.length).toBeGreaterThan(index), {
      timeout: childTimeout,
    });
    const current = fake.calls[index++]!;
    expect(current.request.method).toBe(method);
    return current;
  };
  const ack = { type: "subscription_started" };
  const agent = provider.inventory.result.agents[0]!;
  const inventory = (status: string) => ({
    type: "agent_list",
    agents: [{ ...agent, agent_status: status }],
  });
  const subscribe = async (status: string) => {
    reply(await call("agent.list"), inventory(status));
    const stream = await call("events.subscribe");
    reply(stream, ack, true);
    reply(await call("agent.list"), inventory(status));
    return stream;
  };
  const start = async () => {
    expect(await send({ server: origin, deviceId: id, credential })).toBe("started");
    reply(await call("ping"), provider.ping.result);
    reply(await call("events.subscribe"), ack, true);
    return subscribe("working");
  };
  if (legacy) {
    expect(await send({ kind: "clock", advance: elapsed, jump: -4_000 })).toEqual([]);
  }
  let statusStream = await start();
  const update = (agentStatus: string) =>
    statusStream.socket.write(
      JSON.stringify({
        event: "pane.agent_status_changed",
        data: {
          pane_id: agent.pane_id,
          workspace_id: agent.workspace_id,
          agent_status: agentStatus,
        },
      }) + "\n",
    );

  await waits();
  if (legacy) {
    expect(submissions).toMatchObject([
      { input: { kind: "baseline", sentAt: at(3_000) }, status: 409, minimum: at(6_000) },
    ]);
  } else {
    await advance(6_000);
    update("unknown");
    reply(await call("agent.list"), inventory("unknown"));
    await waits();
    expect(submissions).toMatchObject([
      { input: { kind: "baseline" }, status: 204 },
      { input: { kind: "heartbeat" }, status: 204 },
      {
        input: { kind: "observations", sentAt: at(6_000), observations: [{ status: "unknown" }] },
        status: 204,
      },
    ]);
    await advance(1_000, -4_000);
    update("unknown");
    await waits(250);
    await advance(250);
    statusStream = await subscribe("unknown");
    await waits();
  }
  const recoveryIndex = submissions.length;
  if (restart) {
    // Restart at device time 3.5 with a minimum of 6 saved on disk.
    await advance(7_500 - elapsed);
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
    child = open();
    expect(await send({ kind: "clock", advance: elapsed, jump: -4_000 })).toEqual([]);
    statusStream = await start();
  }
  const scheduledWait = (await waits())[0];
  const expectedWait = 9_000 - elapsed;
  // At device time 5.25, the bound is within the one-second allowance.
  const remaining = await advance(9_250 - elapsed);
  // Also give the earlier connector the inventory so the test checks the missed alert.
  if (Array.isArray(remaining) && remaining.length) update("working");
  reply(await call("agent.list"), inventory("working"));
  await waits();
  await advance(1_250);
  update("blocked");
  reply(await call("agent.list"), inventory("blocked"));
  await waits();
  const state = await db.herdrAgentState.findFirstOrThrow({ where: { deviceId: id } });
  expect(state.attentionReceiptId).not.toBeNull();
  expect(scheduledWait).toBe(expectedWait);
  expect(submissions.slice(recoveryIndex)).toMatchObject([
    {
      input: { kind: "baseline", sentAt: at(6_000), observations: [{ status: "working" }] },
      status: 204,
    },
    { input: { kind: "heartbeat", sentAt: at(6_000) }, status: 204 },
    {
      input: { kind: "observations", sentAt: at(6_500), observations: [{ status: "blocked" }] },
      status: 204,
    },
  ]);
  expect(await send("stop")).toBe("stopped");
  const exited = once(child, "exit", { signal: AbortSignal.timeout(childTimeout) });
  child.disconnect();
  expect(await exited).toEqual([0, null]);
});

it("rejects a new receipt with a saved observation ID and keeps receipt retries idempotent", async () => {
  const { id, credential } = await device();
  const stream = baseline(-100);
  expect((await intake(request(credential, stream))).status).toBe(204);
  expect((await intake(request(credential, signal(stream, 1)))).status).toBe(204);
  const stateBefore = await db.herdrDevice.findUniqueOrThrow({ where: { id } });
  const coverageBefore = await db.herdrCoverage.findFirstOrThrow({ where: { deviceId: id } });
  const agentsBefore = await db.herdrAgentState.findMany({ where: { deviceId: id } });
  const duplicate = {
    ...signal(stream, 2),
    kind: "observations",
    observations: stream.observations,
  };
  const fresh = { ...stream.observations[0]!, observationId: randomUUID(), order: 2 };
  for (const input of [
    duplicate,
    { ...duplicate, observations: [{ ...stream.observations[0]!, status: "blocked" }, fresh] },
    duplicate,
  ]) {
    const response = await intake(request(credential, input));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: { code: "CONFLICT" } });
  }
  expect((await intake(request(credential, stream))).status).toBe(204);
  expect(await db.herdrDevice.findUniqueOrThrow({ where: { id } })).toEqual(stateBefore);
  expect(await db.herdrCoverage.findFirstOrThrow({ where: { deviceId: id } })).toEqual(
    coverageBefore,
  );
  expect(await db.herdrAgentState.findMany({ where: { deviceId: id } })).toEqual(agentsBefore);
  expect(await db.herdrSubmission.count({ where: { deviceId: id } })).toBe(2);
  expect(await db.herdrObservationId.count({ where: { deviceId: id } })).toBe(1);
  // Rejection consumes neither the next sequence nor the new ID in a mixed batch.
  const valid = { ...duplicate, observations: [fresh] };
  expect((await intake(request(credential, valid))).status).toBe(204);
  expect(await db.herdrObservationId.count({ where: { deviceId: id } })).toBe(2);
});

it("serializes receipts with the same observation ID and scopes IDs to the device binding", async () => {
  const first = await device();
  const earlier = baseline(-200);
  const later = baseline(-100);
  later.observations[0]!.observationId = earlier.observations[0]!.observationId;
  const holder = new Client(poolConfig(process.env.TEST_DATABASE_URL!));
  const pending: Promise<Response>[] = [];
  await holder.connect();
  try {
    const {
      rows: [lock],
    } = await holder.query("SELECT current_database() AS name, pg_backend_pid() AS pid");
    assertConnectedToTestDatabase(lock.name);
    await holder.query("BEGIN");
    await holder.query('SELECT id FROM "HerdrDevice" WHERE id = $1 FOR UPDATE', [first.id]);
    async function waitForIntakes(count: number) {
      await expect
        .poll(async () => {
          const [row] = await db.$queryRaw<{ count: number }[]>`
          WITH RECURSIVE blocked(pid) AS (
            SELECT ${lock.pid}::int
            UNION
            SELECT a.pid FROM pg_stat_activity a JOIN blocked b ON b.pid = ANY(pg_blocking_pids(a.pid))
          )
          SELECT (count(*) - 1)::int AS count FROM blocked
        `;
          return row?.count;
        })
        .toBe(count);
    }
    pending.push(intake(request(first.credential, earlier)));
    await waitForIntakes(1);
    pending.push(intake(request(first.credential, later)));
    await waitForIntakes(2);
    await holder.query("COMMIT");
    expect((await Promise.all(pending)).map(({ status }) => status)).toEqual([204, 409]);
  } finally {
    await holder.end();
    await Promise.allSettled(pending);
  }
  expect(await db.herdrSubmission.count({ where: { deviceId: first.id } })).toBe(1);
  expect(await db.herdrObservationId.count({ where: { deviceId: first.id } })).toBe(1);
  const replay = baseline();
  replay.observations[0]!.observationId = earlier.observations[0]!.observationId;
  expect((await intake(request(first.credential, replay))).status).toBe(409);

  const second = await device();
  expect((await intake(request(second.credential, earlier))).status).toBe(204);
  const otherOwner = await createSignedInUser(db, "herdr-other-owner@example.com");
  const otherWorkspace = await db.workspace.findFirstOrThrow({
    where: { ownerId: otherOwner.userId },
  });
  const third = await device(otherOwner.cookie, otherWorkspace.id);
  expect((await intake(request(third.credential, earlier))).status).toBe(204);
  expect(
    await db.herdrObservationId.count({
      where: { observationId: earlier.observations[0]!.observationId },
    }),
  ).toBe(3);
});

it("requires a new baseline after a gap and rejects skipped sequences and older streams", async () => {
  const { id, credential } = await device();
  const stream = baseline(-200);
  expect((await intake(request(credential, signal(stream, 1)))).status).toBe(409);
  expect((await intake(request(credential, stream))).status).toBe(204);
  expect((await intake(request(credential, signal(stream, 2)))).status).toBe(409);
  expect((await intake(request(credential, signal(stream, 1, "gap")))).status).toBe(204);
  const next = {
    ...signal(stream, 2),
    kind: "observations",
    observations: stream.observations,
  };
  expect((await intake(request(credential, next))).status).toBe(409);
  const delayed = baseline(-100);
  const current = { ...baseline(), gapBeforeBaseline: true };
  expect((await intake(request(credential, current))).status).toBe(204);
  expect((await intake(request(credential, delayed))).status).toBe(409);
  expect((await intake(request(credential, baseline(5, stream.streamId)))).status).toBe(409);
  expect((await intake(request(credential, signal(stream, 2)))).status).toBe(409);
  expect((await intake(request(credential, stream))).status).toBe(204);
  expect((await db.herdrDevice.findUniqueOrThrow({ where: { id } })).freshAt).toBeNull();
  expect((await intake(request(credential, signal(current, 1)))).status).toBe(204);
});

it("orders intake behind an in-flight revocation and rejects further writes or retries", async () => {
  const { id, credential } = await device();
  const stream = baseline(-100);
  expect((await intake(request(credential, stream))).status).toBe(204);
  expect((await intake(request(credential, signal(stream, 1)))).status).toBe(204);
  const revoker = new Client(poolConfig(process.env.TEST_DATABASE_URL!));
  await revoker.connect();
  try {
    const {
      rows: [holder],
    } = await revoker.query("SELECT current_database() AS name, pg_backend_pid() AS pid");
    assertConnectedToTestDatabase(holder.name);
    await revoker.query("BEGIN");
    await revoker.query('UPDATE "HerdrDevice" SET "revokedAt" = clock_timestamp() WHERE id = $1', [
      id,
    ]);
    const pending = intake(request(credential, signal(stream, 2)));
    await expect
      .poll(async () => {
        const [row] = await db.$queryRaw<{ blocked: boolean }[]>`
        SELECT EXISTS (
          SELECT FROM pg_stat_activity WHERE ${holder.pid}::int = ANY(pg_blocking_pids(pid))
        ) AS blocked
      `;
        return row?.blocked;
      })
      .toBe(true);
    await revoker.query("COMMIT");
    expect((await pending).status).toBe(401);
  } finally {
    await revoker.end();
  }
  expect((await intake(request(credential, stream))).status).toBe(401);
  const revoked = await revoke(browser("DELETE"), context(workspace, id));
  expect(revoked.status).toBe(200);
  const stored = await db.herdrDevice.findUniqueOrThrow({ where: { id } });
  expect(stored.freshAt).toBeNull();
  expect(stored.sequence).toBe(1);
  expect(await db.herdrSubmission.count()).toBe(2);
});

it("bounds bytes, batches, body read time, encoding, and request rates", async () => {
  const { id, credential } = await device();
  expect((await intake(request(credential, " ".repeat(HERDR_MAX_BODY_BYTES + 1)))).status).toBe(
    413,
  );
  expect(
    (
      await intake(
        request(credential, baseline(), { "content-length": String(HERDR_MAX_BODY_BYTES + 1) }),
      )
    ).status,
  ).toBe(413);
  expect(
    (await intake(request(credential, baseline(), { "content-encoding": "gzip" }))).status,
  ).toBe(400);
  const batch = baseline();
  batch.observations = Array.from({ length: 257 }, (_, index) => ({
    ...batch.observations[0]!,
    observationId: randomUUID(),
    order: index + 1,
  }));
  expect((await intake(request(credential, batch))).status).toBe(400);
  let cancelled = false;
  const slow = new Request(`${BASE_URL}/api/v1/herdr/intake`, {
    method: "POST",
    headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
    body: new ReadableStream({
      cancel() {
        cancelled = true;
      },
    }),
    duplex: "half",
  } as RequestInit);
  expect((await intake(slow)).status).toBe(400);
  expect(cancelled).toBe(true);

  async function fill(key: string, count: number) {
    await db.rateLimit.update({
      where: { key },
      data: { count, lastRequest: BigInt(Date.now() + 60_000) },
    });
  }
  await fill(`herdr:v1:device:${id}`, 90);
  expect((await intake(request(credential, baseline()))).status).toBe(429);
  await fill("herdr:v1:ingress", 600);
  expect((await intake(request("invalid", baseline()))).status).toBe(429);
  expect(await db.herdrSubmission.count()).toBe(0);
});

it("binds an empty stream on its first reading and rejects mixed providers and replays", async () => {
  const { credential, id } = await device();
  const base = baseline(-3_000);
  const old = base.observations[0]!;
  const core = { ...old, provider: "herdr-core", observationId: randomUUID(), order: 2 };
  const send = async (input: unknown, status: number) => {
    expect((await intake(request(credential, input))).status).toBe(status);
  };
  await send({ ...base, observations: [old, core] }, 400);
  await send({ ...base, observations: [{ ...core, provider: "other" }] }, 400);
  for (const key of ["slot", "address", "coreId", "pid", "status_ms", "title", "folder", "name"]) {
    await send({ ...base, observations: [{ ...core, [key]: "SYNTHETIC_PRIVATE" }] }, 400);
  }
  await send({ ...base, observations: [] }, 204);
  await send(signal(base, 1), 204);
  const batch = { ...signal(base, 2), kind: "observations", observations: [core] };
  await send({ ...batch, observations: [old, core] }, 400);
  await send(batch, 204);
  await send(batch, 204);
  await send({ ...batch, observations: [{ ...core, provider: "herdr" }] }, 409);
  await send(signal(base, 3), 204);
  const next = { ...signal(base, 4), kind: "observations" };
  await send({ ...next, observations: [{ ...old, agentSessionId: randomUUID() }] }, 409);
  expect(await db.herdrSubmission.count({ where: { deviceId: id } })).toBe(4);
  await send({ ...next, observations: [{ ...old, provider: "herdr-core" }] }, 204);

  const replacement = baseline();
  await send(
    {
      ...replacement,
      observations: [{ ...replacement.observations[0], observationId: core.observationId }],
    },
    409,
  );
  await send(replacement, 204);
  await send(
    {
      ...signal(replacement, 1),
      kind: "observations",
      observations: [{ ...core, observationId: randomUUID() }],
    },
    409,
  );
});
