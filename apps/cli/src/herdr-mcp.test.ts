import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import {
  HerdrMonitoringDetailReader,
  HerdrMonitoringDetailResponse,
  HerdrMonitoringSummaryReader,
  HerdrMonitoringSummaryResponse,
} from "@devws/contracts/herdr-monitoring";
import cliPackage from "../package.json" with { type: "json" };
import { requestJson, requestLocalMonitoring } from "./api.ts";

const checkedAt = "2026-03-01T10:00:00.000Z";
const cookie = "better-auth.session_token=SENSITIVE_session";
const workspaceId = randomUUID();
const deviceId = randomUUID();
const streamId = randomUUID();
const agentSessionId = randomUUID();
const frame = (method: string, id?: number | string, params?: object) =>
  JSON.stringify({ jsonrpc: "2.0", id, method, params });
const start = [
  frame("initialize", 1, {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "SENSITIVE_client", version: "1" },
  }),
  frame("notifications/initialized"),
];
const call = (id: number, name: string, args?: object) =>
  frame("tools/call", id, { name, arguments: args });

async function run(
  origin: string,
  lines: string[],
  credential = cookie,
  nodeOptions: string[] = [],
) {
  const child = spawn(
    process.execPath,
    [
      ...nodeOptions,
      "src/workspace.ts",
      "herdr",
      "mcp",
      "--server",
      origin,
      "--workspace",
      workspaceId,
    ],
    { env: { ...process.env, DEVWS_MCP_SESSION_COOKIE: credential }, stdio: "pipe" },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.stdin.end(lines.join("\n") + "\n");
  const [code] = await once(child, "close");
  assert.doesNotMatch(stdout + stderr, /SENSITIVE|better-auth|https:\/\//);
  return {
    code,
    stderr,
    frames: stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line)),
  };
}

function withExtraFields(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_, item) =>
      item && typeof item === "object" && !Array.isArray(item)
        ? { ...item, name: "SENSITIVE_future_field" }
        : item,
    ),
  );
}

async function fakeApi(
  t: TestContext,
  response: {
    status?: number;
    content?: string | Buffer;
    body?: unknown;
    detail?: unknown;
    extraFields?: boolean;
  },
) {
  const requests: string[] = [];
  const server = createServer((request, outgoing) => {
    requests.push(request.url!);
    if (request.headers.cookie !== cookie || request.method !== "GET") {
      outgoing.writeHead(401).end();
      return;
    }
    outgoing.writeHead(response.status ?? 200, {
      Location: "https://SENSITIVE.example/",
      "Set-Cookie": "SENSITIVE_response_cookie",
    });
    const data = request.url?.includes("?deviceId=") ? response.detail : response.body;
    outgoing.end(
      response.content ??
        JSON.stringify(response.extraFields ? withExtraFields({ data }) : { data }),
    );
  });
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

test(
  "MCP initializes, discovers fixed tools, and rejects invalid input without a read",
  { timeout: 30_000 },
  async (t) => {
    const { origin, requests } = await fakeApi(t, {});
    const result = await run(origin, [
      frame("tools/list", 0),
      ...start,
      frame("tools/list", 2),
      call(3, "monitor_device", { deviceId, workspaceId }),
      call(4, "monitor_device", { deviceId: "SENSITIVE_path" }),
      call(5, "monitor_devices", { path: "SENSITIVE_path" }),
      call(6, "agent.start", {}),
      frame("tools/list", "SENSITIVE_id"),
      '{"SENSITIVE_parse":',
      " ".repeat(8193) + frame("tools/list", 7),
      frame("ping", 8),
    ]);
    assert.equal(result.code, 0);
    assert.equal(result.stderr, "");
    const [early, initialized, listed, ...errors] = result.frames;
    assert.equal(early.error.code, -32600);
    assert.deepEqual(initialized.result, {
      protocolVersion: "2025-11-25",
      capabilities: { tools: {} },
      serverInfo: { name: "devaxis-monitoring", version: cliPackage.version },
    });
    assert.deepEqual(
      listed.result.tools.map((tool: { name: string }) => tool.name),
      ["monitor_devices", "monitor_device"],
    );
    assert.ok(
      listed.result.tools.every(
        (tool: { annotations: { readOnlyHint: boolean } }) => tool.annotations.readOnlyHint,
      ),
    );
    assert.deepEqual(
      errors.map((item) => item.error?.code),
      [-32602, -32602, -32602, -32602, -32600, -32700, -32700, undefined],
    );
    assert.deepEqual(
      errors.slice(4, 7).map(({ id }) => id),
      [null, null, null],
    );
    assert.deepEqual(errors.at(-1), { jsonrpc: "2.0", id: 8, result: {} });
    assert.deepEqual(requests, []);
  },
);

test(
  "MCP bounds and projects real stdout frames and preserves freshness and observed state",
  { timeout: 30_000 },
  async (t) => {
    const reading = { agentSessionId, agentType: "codex", status: "idle", observedAt: checkedAt };
    const activity = {
      agentType: "codex",
      sessions: 1,
      observations: 61,
      attentionEvents: 0,
      finishedTurns: 2,
      observedMilliseconds: { idle: 0, working: 0, blocked: 0, done: 0 },
    };
    const projectId = randomUUID();
    const summary = {
      id: deviceId,
      streamId,
      freshness: "online",
      coverage: "stale",
      lastHeartbeatAt: checkedAt,
    };
    const device = {
      ...summary,
      readings: Array(61).fill(reading),
      readingsTruncated: false,
      history: [
        { kind: "gap", streamId, receivedAt: checkedAt },
        ...Array(49).fill({ kind: "observation", streamId, ...reading }),
      ],
      historyTruncated: true,
      activity: {
        windowStart: checkedAt,
        limited: false,
        byAgentType: [activity],
        byProject: [
          {
            projectId,
            label: "SENSITIVE_project",
            projectColor: "mint",
            projectIcon: "orbit",
            byAgentType: [activity],
          },
        ],
      },
      attention: [
        { receiptId: randomUUID(), agentSessionId, agentType: "codex", observedAt: checkedAt },
      ],
      attentionTruncated: false,
      olderAlertCursor: null,
      newerAlertCursor: null,
    };
    const response = {
      extraFields: false,
      body: {
        checkedAt,
        devicesTruncated: true,
        devices: [
          summary,
          { ...summary, id: randomUUID(), freshness: "offline" },
          { ...summary, id: randomUUID(), coverage: "current" },
          ...Array.from({ length: 17 }, () => ({ ...summary, id: randomUUID() })),
        ],
      },
      detail: {
        checkedAt,
        devices: [device],
        associationsTruncated: true,
        associations: Array.from({ length: 50 }, (_, index) => ({
          id: randomUUID(),
          agent: { deviceId, streamId, agentSessionId },
          target:
            index === 0
              ? { type: "task", projectId, taskId: randomUUID() }
              : index === 1
                ? { type: "workSession", projectId, workSessionId: randomUUID() }
                : { type: "project", projectId },
          label: "SENSITIVE_label",
          projectColor: "mint",
          projectIcon: "orbit",
          archived: false,
        })),
      },
    };
    const { origin, requests } = await fakeApi(t, response);
    const calls = [...start, call(2, "monitor_devices"), call(3, "monitor_device", { deviceId })];
    const { code, stderr, frames } = await run(origin, calls);
    assert.equal(code, 0);
    assert.equal(stderr, "");
    assert.deepEqual(requests, [
      `/api/v1/workspaces/${workspaceId}/herdr-monitoring?deviceLimit=20`,
      `/api/v1/workspaces/${workspaceId}/herdr-monitoring?deviceId=${deviceId}`,
    ]);
    const list = frames[1].result.structuredContent;
    const detail = frames[2].result.structuredContent.device;
    assert.equal(list.truncated, true);
    assert.equal(list.devices.length, 20);
    assert.deepEqual(
      list.devices.slice(0, 3).map((item: typeof device) => [item.freshness, item.coverage]),
      [
        ["online", "stale"],
        ["offline", "stale"],
        ["online", "current"],
      ],
    );
    assert.equal(detail.readings.items[0].status, "idle");
    for (const section of [detail.readings, detail.associations]) {
      assert.equal(section.items.length, 50);
      assert.equal(section.truncated, true);
    }
    assert.equal(detail.history.items.length, 50);
    assert.equal(detail.history.truncated, true);
    assert.equal(detail.activity.byProject.truncated, true);
    assert.deepEqual(detail.activity.byAgentType.items, [activity]);
    assert.deepEqual(detail.activity.byProject.items[0].byAgentType.items, [activity]);
    assert.ok(
      detail.associations.items.every(
        (item: { agent: { deviceId: string } }) => item.agent.deviceId === deviceId,
      ),
    );
    assert.deepEqual(
      JSON.parse(frames[2].result.content[0].text),
      frames[2].result.structuredContent,
    );

    // Include the envelope, every nested object and the duration record.
    for (const [server, reader, data] of [
      [HerdrMonitoringSummaryResponse, HerdrMonitoringSummaryReader, response.body],
      [HerdrMonitoringDetailResponse, HerdrMonitoringDetailReader, response.detail],
    ] as const) {
      const extended = withExtraFields({ data });
      assert.equal(server.safeParse(extended).success, false);
      assert.equal(server.safeParse({ data: withExtraFields(data) }).success, false);
      assert.deepEqual(reader.parse(extended), server.parse({ data }));
    }
    const { finishedTurns } = activity;
    Reflect.deleteProperty(activity, "finishedTurns");
    const legacy = (await run(origin, calls)).frames[2].result.structuredContent.device.activity;
    assert.deepEqual(legacy.byAgentType.items, [activity]);
    assert.deepEqual(legacy.byProject.items[0].byAgentType.items, [activity]);
    activity.finishedTurns = finishedTurns;
    response.extraFields = true;
    assert.deepEqual(await run(origin, calls), { code, stderr, frames });

    const detailReply = (changes: object) => ({
      data: { ...response.detail, devices: [{ ...device, ...changes }] },
    });
    const association = response.detail.associations[0]!;
    const wrongTarget = {
      data: {
        ...response.detail,
        associations: [
          { ...association, target: { ...association.target, type: "SENSITIVE_unknown" } },
        ],
      },
    };
    const wrongKind = detailReply({
      history: [{ ...device.history[0], kind: "SENSITIVE_unknown" }],
    });
    for (const invalid of [
      wrongTarget,
      wrongKind,
      detailReply({ readings: [{ ...reading, provider: "SENSITIVE_unknown" }] }),
      detailReply({ readings: [{ ...reading, status: "SENSITIVE_unknown" }] }),
      detailReply({ attention: Array(21).fill(device.attention[0]) }),
      detailReply({ history: Array(51).fill(device.history[0]) }),
      detailReply({
        activity: {
          ...device.activity,
          byAgentType: [
            { ...activity, observedMilliseconds: { ...activity.observedMilliseconds, idle: -1 } },
          ],
        },
      }),
      detailReply({
        activity: { ...device.activity, byProject: Array(51).fill(device.activity.byProject[0]) },
      }),
      { data: { ...response.detail, associations: Array(51).fill(association) } },
      { error: {}, data: response.detail },
    ]) {
      assert.equal(HerdrMonitoringDetailReader.safeParse(withExtraFields(invalid)).success, false);
    }
    for (const reply of [wrongTarget, wrongKind]) {
      const api = await fakeApi(t, { detail: reply.data, extraFields: true });
      const result = await run(api.origin, [...start, call(2, "monitor_device", { deviceId })]);
      assert.deepEqual(result.frames[1].result.structuredContent, { status: "unavailable" });
    }
  },
);

test(
  "MCP returns fixed unavailable frames for missing access, redirects and invalid replies",
  { timeout: 30_000 },
  async (t) => {
    const response = { status: 401, content: "SENSITIVE_backend_error" };
    const { origin } = await fakeApi(t, response);
    for (const status of [401, 403, 404, 307, 200]) {
      response.status = status;
      const { code, stderr, frames } = await run(origin, [...start, call(2, "monitor_devices")]);
      assert.equal(code, 0);
      assert.equal(stderr, "");
      assert.equal(frames[1].result.isError, true);
      assert.deepEqual(frames[1].result.structuredContent, { status: "unavailable" });
    }
    const rejected = await run("https://SENSITIVE.example", start);
    assert.equal(rejected.code, 1);
    assert.deepEqual(rejected.frames, []);
    assert.equal(rejected.stderr, "Use a literal loopback HTTP origin.\n");
  },
);

test(
  "MCP rejects oversized device and nested arrays before parsing any elements",
  { timeout: 30_000 },
  async (t) => {
    const response = { content: "" };
    const { origin } = await fakeApi(t, response);
    const items = Array(1_380_000).fill({});
    for (const devices of [
      items,
      [
        {
          id: deviceId,
          streamId,
          freshness: "online",
          coverage: "current",
          lastHeartbeatAt: checkedAt,
          readings: items,
          readingsTruncated: false,
          history: [],
          historyTruncated: false,
          attention: [],
          attentionTruncated: false,
          newerAlertCursor: null,
          olderAlertCursor: null,
          activity: { windowStart: checkedAt, limited: false, byProject: [], byAgentType: [] },
        },
      ],
    ]) {
      response.content = JSON.stringify({
        data: { checkedAt, devices, associations: [], associationsTruncated: false },
      });
      assert.ok(Buffer.byteLength(response.content) < 4 * 1024 * 1024);
      const result = await run(
        origin,
        [...start, call(2, "monitor_device", { deviceId }), frame("ping", 3)],
        cookie,
        ["--max-old-space-size=256"],
      );
      assert.equal(result.code, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.frames[1].result.structuredContent, { status: "unavailable" });
      assert.deepEqual(result.frames[2].result, {});
    }
  },
);

test(
  "MCP rejects an invalid envelope, nested fields and malformed UTF-8",
  { timeout: 30_000 },
  async (t) => {
    const response: { content?: string | Buffer } = {};
    const { origin } = await fakeApi(t, response);
    const empty = { checkedAt, devices: [], devicesTruncated: false };
    const summary = {
      id: deviceId,
      streamId,
      freshness: "online",
      coverage: "current",
      lastHeartbeatAt: checkedAt,
    };
    for (const reply of [
      JSON.stringify({ data: empty, error: {} }),
      JSON.stringify(withExtraFields({ data: { ...empty, devicesTruncated: "false" } })),
      JSON.stringify(
        withExtraFields({
          data: { ...empty, devices: [{ ...summary, freshness: "SENSITIVE_unknown" }] },
        }),
      ),
      JSON.stringify(withExtraFields({ data: { ...empty, devices: Array(21).fill(summary) } })),
      Buffer.concat([
        Buffer.from(JSON.stringify({ data: empty }).slice(0, -1) + ',"unknown":"'),
        Buffer.from([255]),
        Buffer.from('"}'),
      ]),
      JSON.stringify({
        data: { checkedAt, devices: [], associations: [], associationsTruncated: false },
      }),
    ]) {
      response.content = reply;
      const result = await run(origin, [...start, call(2, "monitor_devices")]);
      assert.equal(result.code, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(result.frames[1].result.structuredContent, { status: "unavailable" });
    }
  },
);

test("MCP closes an HTTP upgrade and serves the next frame", { timeout: 30_000 }, async (t) => {
  let socketClosed = false;
  const server = createServer((request) => {
    request.socket.once("close", () => {
      socketClosed = true;
    });
    request.socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n",
    );
  });
  const ready = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await ready;
  t.after(() => server.closeAllConnections());
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const result = await run(origin, [...start, call(2, "monitor_devices"), frame("ping", 3)]);
  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.equal(socketClosed, true);
  assert.deepEqual(result.frames[1].result.structuredContent, { status: "unavailable" });
  assert.deepEqual(result.frames[2].result, {});
});

test(
  "MCP exits with a fixed notice when the parent closes stdout",
  { timeout: 30_000 },
  async () => {
    const child = spawn(
      process.execPath,
      [
        "src/workspace.ts",
        "herdr",
        "mcp",
        "--server",
        "http://127.0.0.1:3100",
        "--workspace",
        workspaceId,
      ],
      { stdio: "pipe" },
    );
    child.stdout.destroy();
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.stdin.write(start[0] + "\n");
    assert.deepEqual(await once(child, "close"), [0, null]);
    assert.equal(stderr, "The local Herdr output ended.\n");
  },
);

test(
  "JSON helpers reject socket close, incomplete responses and absolute timeouts",
  { timeout: 4_000 },
  async (t) => {
    const timeout = AbortSignal.timeout;
    t.mock.method(AbortSignal, "timeout", (ms: number) => {
      assert.equal(ms, 10_000);
      return timeout(150);
    });
    const server = createServer((request, outgoing) => {
      if (request.url === "/close") request.socket.destroy();
      if (request.url === "/partial") {
        outgoing.writeHead(200, { "Content-Length": 40 }).write("{");
        setImmediate(() => request.socket.destroy());
      }
    });
    const ready = once(server, "listening");
    server.listen(0, "127.0.0.1");
    await ready;
    t.after(() => server.closeAllConnections());
    t.after(() => server.close());
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    for (const path of ["/close", "/partial", "/timeout"]) {
      const url = new URL(path, origin);
      await assert.rejects(
        requestJson(url, "synthetic", "timer", 2048),
        /^Error: The timer server/,
      );
      await assert.rejects(
        requestJson(url, "synthetic", "task", 2048, "{}"),
        /^Error: The task server/,
      );
      await assert.rejects(requestLocalMonitoring(url, cookie), /^Error: The monitoring server/);
    }
  },
);

test("MCP rejects malformed UTF-8 in a permitted detail field", { timeout: 30_000 }, async (t) => {
  const projectId = randomUUID();
  const data = {
    checkedAt,
    devices: [
      {
        id: deviceId,
        streamId,
        freshness: "online",
        coverage: "current",
        lastHeartbeatAt: checkedAt,
        readings: [],
        readingsTruncated: false,
        history: [],
        historyTruncated: false,
        attention: [],
        attentionTruncated: false,
        newerAlertCursor: null,
        olderAlertCursor: null,
        activity: { windowStart: checkedAt, limited: false, byProject: [], byAgentType: [] },
      },
    ],
    associations: [
      {
        id: randomUUID(),
        agent: { deviceId, streamId, agentSessionId },
        archived: false,
        target: { type: "project", projectId },
        label: "BAD_BYTE",
      },
    ],
    associationsTruncated: false,
  };
  const [before, after] = JSON.stringify({ data }).split("BAD_BYTE");
  const { origin } = await fakeApi(t, {
    content: Buffer.concat([Buffer.from(before!), Buffer.from([255]), Buffer.from(after!)]),
  });
  const result = await run(origin, [...start, call(2, "monitor_device", { deviceId })]);
  assert.equal(result.code, 0);
  assert.equal(result.stderr, "");
  assert.deepEqual(result.frames[1].result.structuredContent, { status: "unavailable" });
});
