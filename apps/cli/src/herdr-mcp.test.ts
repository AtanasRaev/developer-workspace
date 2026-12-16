import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";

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

async function run(origin: string, lines: string[], credential = cookie) {
  const child = spawn(
    process.execPath,
    ["src/workspace.ts", "herdr", "mcp", "--server", origin, "--workspace", workspaceId],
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

async function fakeApi(
  t: TestContext,
  response: {
    status?: number;
    content?: string;
    body?: unknown;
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
    outgoing.end(response.content ?? JSON.stringify({ data: response.body, private: "SENSITIVE" }));
  });
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests };
}

test("MCP initializes, discovers fixed tools, and rejects invalid input without a read", async (t) => {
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
    serverInfo: { name: "devaxis-monitoring", version: "0.7" },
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
});

test("MCP bounds and projects real stdout frames and preserves freshness and observed state", async (t) => {
  const reading = {
    agentSessionId,
    agentType: "codex",
    status: "idle",
    observedAt: checkedAt,
    title: "SENSITIVE_terminal_title",
    cwd: "SENSITIVE_home",
    tokens: "SENSITIVE_tokens",
  };
  const activity = {
    agentType: "codex",
    sessions: 1,
    observations: 61,
    attentionEvents: 0,
    observedMilliseconds: { idle: 0, working: 0, blocked: 0, done: 0 },
    model: "SENSITIVE_model",
  };
  const projectId = randomUUID();
  const device = {
    id: deviceId,
    streamId,
    freshness: "online",
    coverage: "stale",
    lastHeartbeatAt: checkedAt,
    hostname: "SENSITIVE_hostname",
    readings: Array(61).fill(reading),
    readingsTruncated: false,
    history: Array(61).fill({ kind: "observation", streamId, ...reading }),
    activity: {
      windowStart: checkedAt,
      limited: false,
      byAgentType: [activity],
      byProject: [{ projectId, label: "SENSITIVE_project", byAgentType: [activity] }],
    },
    attention: [],
    attentionTruncated: false,
    olderAlertCursor: null,
    newerAlertCursor: null,
  };
  const { origin, requests } = await fakeApi(t, {
    body: {
      checkedAt,
      devicesTruncated: true,
      devices: [
        device,
        { ...device, id: randomUUID(), freshness: "offline" },
        { ...device, id: randomUUID(), coverage: "current" },
        ...Array.from({ length: 18 }, () => ({ ...device, id: randomUUID() })),
      ],
      associations: [
        ...Array.from({ length: 51 }, () => ({
          id: randomUUID(),
          agent: { deviceId, streamId, agentSessionId },
          target: { type: "project", projectId },
          label: "SENSITIVE_label",
          archived: false,
        })),
        {
          id: randomUUID(),
          agent: { deviceId: randomUUID(), streamId, agentSessionId },
          target: { type: "project", projectId },
          label: "SENSITIVE_cross_device",
          archived: false,
        },
      ],
    },
  });
  const { code, stderr, frames } = await run(origin, [
    ...start,
    call(2, "monitor_devices"),
    call(3, "monitor_device", { deviceId }),
  ]);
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
  for (const section of [detail.readings, detail.history, detail.associations]) {
    assert.equal(section.items.length, 50);
    assert.equal(section.truncated, true);
  }
  assert.ok(
    detail.associations.items.every(
      (item: { agent: { deviceId: string } }) => item.agent.deviceId === deviceId,
    ),
  );
  assert.deepEqual(
    JSON.parse(frames[2].result.content[0].text),
    frames[2].result.structuredContent,
  );
});

test("MCP returns fixed unavailable frames for missing access, redirects and invalid replies", async (t) => {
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
});
