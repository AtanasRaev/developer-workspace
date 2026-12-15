import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { test } from "node:test";
import fixture from "./fixtures/herdr-0.9.5.json" with { type: "json" };
import {
  discoverHerdrAgents,
  HerdrDiscoveryApproval,
  type HerdrDiscoveryTransport,
} from "./herdr-discovery.ts";

const [approved, excluded] = fixture.inventory.result.agents;
assert.ok(approved && excluded);
const selection = { endpoint: "fixture:local", workspaceIds: [approved.workspace_id] };
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const inventoryWith = (...agents: unknown[]) => ({
  ...fixture.inventory,
  result: { ...fixture.inventory.result, agents },
});
const exactCalls = [
  [selection.endpoint, { id: "discovery:ping", method: "ping", params: {} }],
  [selection.endpoint, { id: "discovery:agent.list", method: "agent.list", params: {} }],
];

function fakeTransport(
  respond: HerdrDiscoveryTransport = async (_endpoint, request) =>
    encode(request.method === "ping" ? fixture.ping : fixture.inventory),
) {
  const calls: Parameters<HerdrDiscoveryTransport>[] = [];
  const transport: HerdrDiscoveryTransport = (endpoint, request) => {
    calls.push([endpoint, request]);
    return respond(endpoint, request);
  };
  return { calls, transport };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

test("reads only the pinned fixture inventory and emits the discovery allowlist", async (t) => {
  assert.equal(fixture.schemaVersion, 1);
  const now = "2026-01-02T03:04:05.000Z";
  t.mock.method(Date, "now", () => Date.parse(now));
  const { calls, transport } = fakeTransport();
  const observations = await discoverHerdrAgents(
    selection,
    new HerdrDiscoveryApproval(selection),
    transport,
  );
  assert.deepEqual(calls, exactCalls);
  const [observation] = observations;
  assert.ok(observation);
  const { agentSessionId, observationId } = observation;
  const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  assert.match(agentSessionId, uuidV4);
  assert.match(observationId, uuidV4);
  assert.notEqual(agentSessionId, observationId);
  assert.deepEqual(observations, [
    {
      provider: "herdr",
      agentSessionId,
      observationId,
      agentType: "codex",
      status: "working",
      observedAt: now,
      order: 1,
    },
  ]);
});

test("makes no read without current approval for the exact endpoint and workspace set", async () => {
  const { calls, transport } = fakeTransport();
  const withdrawn = new HerdrDiscoveryApproval(selection);
  withdrawn.withdraw();
  const mismatches = [
    undefined,
    withdrawn,
    new HerdrDiscoveryApproval({ ...selection, endpoint: "fixture:other" }),
    new HerdrDiscoveryApproval({ ...selection, workspaceIds: [excluded.workspace_id] }),
    new HerdrDiscoveryApproval({ ...selection, workspaceIds: [] }),
    new HerdrDiscoveryApproval({
      ...selection,
      workspaceIds: [...selection.workspaceIds, excluded.workspace_id],
    }),
  ];
  for (const approval of mismatches) {
    assert.deepEqual(await discoverHerdrAgents(selection, approval, transport), []);
  }
  const emptySelection = { ...selection, workspaceIds: [] };
  assert.deepEqual(
    await discoverHerdrAgents(
      emptySelection,
      new HerdrDiscoveryApproval(emptySelection),
      transport,
    ),
    [],
  );
  assert.deepEqual(calls, []);
});

test("matches workspace sets independently of order and takes a copy at approval", async () => {
  const workspaceIds = [approved.workspace_id, excluded.workspace_id];
  const approval = new HerdrDiscoveryApproval({ ...selection, workspaceIds });
  workspaceIds.pop();
  const { calls, transport } = fakeTransport();
  assert.deepEqual(
    await discoverHerdrAgents({ ...selection, workspaceIds }, approval, transport),
    [],
  );
  assert.deepEqual(calls, []);

  const reversedScope = {
    ...selection,
    workspaceIds: [excluded.workspace_id, approved.workspace_id],
  };
  assert.equal((await discoverHerdrAgents(reversedScope, approval, transport)).length, 2);
  assert.deepEqual(calls, exactCalls);
});

for (const method of ["ping", "agent.list"] as const) {
  test(`withdrawal during ${method} discards the reply`, async () => {
    const approval = new HerdrDiscoveryApproval(selection);
    const started = deferred<void>();
    const reply = deferred<Uint8Array>();
    const { calls, transport } = fakeTransport(async (_endpoint, request) => {
      if (request.method !== method) return encode(fixture.ping);
      started.resolve();
      return reply.promise;
    });
    const pending = discoverHerdrAgents(selection, approval, transport);
    await started.promise;
    approval.withdraw();
    reply.resolve(encode(method === "ping" ? fixture.ping : fixture.inventory));
    assert.deepEqual(await pending, []);
    assert.deepEqual(calls, method === "ping" ? exactCalls.slice(0, 1) : exactCalls);
  });
}

test("rejects incompatible versions and protocols before reading the inventory", async () => {
  for (const change of [{ version: "SENSITIVE_other_version" }, { protocol: 23 }]) {
    const { calls, transport } = fakeTransport(async () =>
      encode({ ...fixture.ping, result: { ...fixture.ping.result, ...change } }),
    );
    await assert.rejects(
      discoverHerdrAgents(selection, new HerdrDiscoveryApproval(selection), transport),
      {
        message: "HERDR_UNSUPPORTED_VERSION",
      },
    );
    assert.deepEqual(calls, exactCalls.slice(0, 1));
  }
});

test("rejects malformed or oversized handshakes before reading the inventory", async () => {
  const result = fixture.ping.result;
  const malformed = [
    Buffer.from([0xff]),
    Buffer.from("{"),
    encode({ ...fixture.ping, id: "SENSITIVE_wrong_id" }),
    encode({ ...fixture.ping, error: "SENSITIVE_error" }),
    encode({ ...fixture.ping, result: { type: "pong" } }),
    encode({ ...fixture.ping, result: { ...result, protocol: "22" } }),
    encode({ ...fixture.ping, result: { ...result, capabilities: [] } }),
  ];
  for (const [reply, message] of [
    ...malformed.map((bytes) => [bytes, "HERDR_MALFORMED_REPLY"] as const),
    [Buffer.alloc(256 * 1024 + 1), "HERDR_REPLY_TOO_LARGE"] as const,
  ]) {
    const { calls, transport } = fakeTransport(async () => reply);
    await assert.rejects(
      discoverHerdrAgents(selection, new HerdrDiscoveryApproval(selection), transport),
      { message },
    );
    assert.deepEqual(calls, exactCalls.slice(0, 1));
  }
});

test("rejects the entire inventory on a malformed row or when a limit is exceeded", async () => {
  const malformed = [
    { ...fixture.inventory, result: { type: "agent_list", agents: {} } },
    { ...fixture.inventory, result: { ...fixture.inventory.result, type: "pong" } },
    inventoryWith(approved, { ...excluded, pane_id: undefined }),
    inventoryWith({ ...approved, agent_status: null }),
    inventoryWith({ ...approved, agent: { label: "codex" } }),
    inventoryWith({ ...approved, agent_session: { kind: "path" } }),
    inventoryWith({ ...approved, tokens: { model: 42 } }),
    inventoryWith({ ...approved, state_change_seq: -1 }),
  ];
  for (const [reply, message] of [
    ...malformed.map((value) => [encode(value), "HERDR_MALFORMED_REPLY"] as const),
    [
      encode(inventoryWith(approved, ...Array(256).fill(excluded))),
      "HERDR_TOO_MANY_AGENTS",
    ] as const,
    [
      encode(inventoryWith({ ...approved, title: "x".repeat(256 * 1024) })),
      "HERDR_REPLY_TOO_LARGE",
    ] as const,
  ]) {
    const { calls, transport } = fakeTransport(async (_endpoint, request) =>
      request.method === "ping" ? encode(fixture.ping) : reply,
    );
    await assert.rejects(
      discoverHerdrAgents(selection, new HerdrDiscoveryApproval(selection), transport),
      { message },
    );
    assert.deepEqual(calls, exactCalls);
  }
});

for (const field of ["revision", "completion_seq", "state_change_seq"]) {
  for (const [source, valid] of [
    ["0", true],
    ["9007199254740993", true],
    ["18446744073709551615", true],
    ["18446744073709551616", false],
    ["18446744073709551617", false],
    ["-1", false],
    ["-0", false],
    ["1.0", false],
    ["1e0", false],
    ["01", false],
    ['"1"', false],
  ] as const) {
    test(`checks the original JSON for ${field}: ${source}`, async () => {
      const inventory = JSON.stringify(
        inventoryWith({ ...approved, [field]: "COUNTER_TEST_TOKEN" }),
      ).replace('"COUNTER_TEST_TOKEN"', source);
      const { transport } = fakeTransport(async (_endpoint, request) =>
        request.method === "ping" ? encode(fixture.ping) : Buffer.from(inventory),
      );
      const result = discoverHerdrAgents(
        selection,
        new HerdrDiscoveryApproval(selection),
        transport,
      );
      if (valid) {
        assert.equal((await result).length, 1);
      } else {
        await assert.rejects(result, { message: "HERDR_MALFORMED_REPLY" });
      }
    });
  }
}

test("accepts an empty inventory and an inventory at both response limits", async () => {
  const atRecordLimit = encode(inventoryWith(approved, ...Array(255).fill(excluded)));
  const atBothLimits = Buffer.concat([
    atRecordLimit,
    Buffer.alloc(256 * 1024 - atRecordLimit.length, " "),
  ]);
  for (const [reply, count] of [
    [encode(inventoryWith()), 0],
    [atBothLimits, 1],
  ] as const) {
    const { calls, transport } = fakeTransport(async (_endpoint, request) =>
      request.method === "ping" ? encode(fixture.ping) : reply,
    );
    const observations = await discoverHerdrAgents(
      selection,
      new HerdrDiscoveryApproval(selection),
      transport,
    );
    assert.equal(observations.length, count);
    assert.deepEqual(calls, exactCalls);
  }
});

test("keeps unknown labels and status uncertain even if display fields suggest known values", async () => {
  const { transport } = fakeTransport(async (_endpoint, request) =>
    encode(
      request.method === "ping"
        ? fixture.ping
        : inventoryWith(
            {
              ...approved,
              agent: "SENSITIVE_custom_agent",
              agent_status: "SENSITIVE_custom_state",
              display_agent: "claude",
            },
            { ...approved, agent: null, agent_status: "unknown" },
            { ...approved, agent: undefined, agent_status: "blocked" },
          ),
    ),
  );
  const result = await discoverHerdrAgents(
    selection,
    new HerdrDiscoveryApproval(selection),
    transport,
  );
  assert.deepEqual(
    result.map(({ agentType, status, order }) => ({ agentType, status, order })),
    [
      { agentType: "unknown", status: "blocked", order: 1 },
      { agentType: "unknown", status: "unknown", order: 2 },
      { agentType: "unknown", status: "unknown", order: 3 },
    ],
  );
  assert.doesNotMatch(JSON.stringify(result), /SENSITIVE_/);
});

test("excluded activity and provider ordering leave the accepted output and order unchanged", async (t) => {
  t.mock.method(Date, "now", () => 0);
  let issuedIds = 0;
  t.mock.method(
    crypto,
    "randomUUID",
    () => `00000000-0000-4000-8000-${String(++issuedIds).padStart(12, "0")}`,
  );
  const second = {
    ...approved,
    pane_id: "SENSITIVE_second_pane",
    agent: "claude",
    agent_status: "done",
  };
  const approval = new HerdrDiscoveryApproval(selection);
  const discover = (...rows: unknown[]) => {
    const { transport } = fakeTransport(async (_endpoint, request) =>
      encode(request.method === "ping" ? fixture.ping : inventoryWith(...rows)),
    );
    return discoverHerdrAgents(selection, approval, transport);
  };
  const initial = await discover(approved, excluded, second);
  issuedIds = 0;
  const changed = await discover(
    { ...excluded, revision: 9981, agent_status: "working" },
    second,
    { ...excluded, pane_id: "SENSITIVE_new_pane", agent_status: "done" },
    approved,
  );
  assert.deepEqual(changed, initial);
  assert.deepEqual(
    changed.map(({ order }) => order),
    [1, 2],
  );
  assert.doesNotMatch(JSON.stringify(changed), /SENSITIVE_/);
});

test("provider text grants no authority and stays out of observations, errors, and logs", async (t) => {
  const observedAt = "2026-01-02T03:04:05.000Z";
  const agentSessionId = "d13e489f-3733-4931-8c1f-14492f151632";
  const observationId = "00000000-0000-4000-8000-000000000002";
  t.mock.method(Date, "now", () => Date.parse(observedAt));
  let issuedIds = 0;
  t.mock.method(crypto, "randomUUID", () => (issuedIds++ === 0 ? agentSessionId : observationId));
  const logged: string[] = [];
  const capture = (chunk: unknown) => {
    logged.push(String(chunk));
    return true;
  };
  const sideEffects: unknown[][] = [];
  const captureEffect = (...args: unknown[]) => {
    sideEffects.push(args);
    throw new Error("Unexpected adapter side effect");
  };
  t.mock.method(process.stdout, "write", capture);
  t.mock.method(process.stderr, "write", capture);
  for (const key of ["open", "openSync", "readFile", "readFileSync", "createReadStream"] as const) {
    t.mock.method(fs, key, captureEffect);
  }
  for (const key of ["open", "readFile"] as const) t.mock.method(fsPromises, key, captureEffect);
  for (const key of [
    "exec",
    "execSync",
    "execFile",
    "execFileSync",
    "spawn",
    "spawnSync",
    "fork",
  ] as const) {
    t.mock.method(childProcess, key, captureEffect);
  }
  t.mock.method(globalThis, "fetch", captureEffect);
  syncBuiltinESMExports();

  const approval = new HerdrDiscoveryApproval(selection);
  const hostile = {
    method: "command.invoke",
    params: { command: "SENSITIVE_command" },
    endpoint: "fixture:SENSITIVE_endpoint",
    destination: "https://example.invalid/SENSITIVE_destination",
    path: "/fixture/SENSITIVE_path",
    approval: { workspaceIds: [excluded.workspace_id], approved: true },
  };
  const { calls, transport } = fakeTransport(async (_endpoint, request) =>
    encode(
      request.method === "ping"
        ? { ...fixture.ping, result: { ...fixture.ping.result, ...hostile } }
        : inventoryWith({ ...approved, ...hostile }, excluded),
    ),
  );
  const broken = fakeTransport(async (_endpoint, request) => {
    if (request.method === "ping") return encode(fixture.ping);
    throw new Error("SENSITIVE_transport_error");
  });
  const providerError = fakeTransport(async () =>
    encode({
      id: fixture.ping.id,
      error: { code: "SENSITIVE_provider_code", message: "SENSITIVE_provider_error" },
    }),
  );
  const errors: unknown[] = [];
  let observations;
  try {
    observations = await discoverHerdrAgents(selection, approval, transport);
    for (const fake of [broken, providerError]) {
      await discoverHerdrAgents(selection, approval, fake.transport).catch((error: unknown) =>
        errors.push(error),
      );
    }
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }

  assert.deepEqual(calls, exactCalls);
  assert.deepEqual(broken.calls, exactCalls);
  assert.deepEqual(providerError.calls, exactCalls.slice(0, 1));
  assert.deepEqual(observations, [
    {
      provider: "herdr",
      agentSessionId,
      observationId,
      agentType: "codex",
      status: "working",
      observedAt,
      order: 1,
    },
  ]);
  assert.deepEqual(
    errors.map((error) => (error instanceof Error ? error.message : error)),
    ["HERDR_READ_FAILED", "HERDR_MALFORMED_REPLY"],
  );
  for (const error of errors) {
    assert.ok(error instanceof Error);
    assert.equal(error.cause, undefined);
    assert.doesNotMatch(String(error.stack), /SENSITIVE_/);
  }
  assert.doesNotMatch(JSON.stringify({ observations, errors, logged }), /SENSITIVE_/);
  assert.deepEqual(logged, []);
  assert.deepEqual(sideEffects, []);
});
