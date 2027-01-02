import { join } from "node:path";
import { GET as schema } from "@/app/api/v1/openapi.json/route";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  type HerdrLinkInput,
  HerdrMonitoringDetailResponse,
  HerdrMonitoringDetailReader,
  type HerdrMonitoring,
  type HerdrProjectMonitoring,
  HerdrMonitoringQuery,
  herdrDeviceListLimit,
} from "@devws/contracts/herdr-monitoring";
import { agent, fakeHerdrCore, PLANTED } from "../../../cli/src/fixtures/herdr-core-server";
import { startCoreCli } from "../../../cli/src/fixtures/herdr-core-run";
import { syntheticHttps } from "../../../cli/src/fixtures/herdr-https";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { GET as accountExport } from "@/app/api/v1/account/export.zip/route";
import { POST as intake } from "@/app/api/v1/herdr/intake/route";
import { GET as workspaceExport } from "@/app/api/v1/workspaces/[id]/export.zip/route";
import {
  GET as listDevices,
  POST as enroll,
} from "@/app/api/v1/workspaces/[id]/herdr-devices/route";
import { DELETE as revoke } from "@/app/api/v1/workspaces/[id]/herdr-devices/[deviceId]/route";
import { DELETE as unlink } from "@/app/api/v1/workspaces/[id]/herdr-monitoring/associations/[associationId]/route";
import { POST as link } from "@/app/api/v1/workspaces/[id]/herdr-monitoring/associations/route";
import { GET as history } from "@/app/api/v1/workspaces/[id]/herdr-history/route";
import { GET as monitor } from "@/app/api/v1/workspaces/[id]/herdr-monitoring/route";
import { GET as targets } from "@/app/api/v1/workspaces/[id]/herdr-monitoring/targets/route";
import { HerdrObservations } from "@/components/app/herdr-observations";
import type { PrismaClient } from "@/generated/prisma/client";
import * as database from "@/lib/db";
import { getHerdrMonitoring, getHerdrMonitoringPageData } from "@/modules/herdr/monitoring";
import { updateTask } from "@/modules/tasks";
import { requireAuth } from "@/modules/workspaces/authorization";
import {
  herdrBaseline,
  herdrObservation,
  herdrObservationBatch,
  herdrSignal,
} from "../fixtures/herdr-monitoring";
import { authRequest, BASE_URL, PASSWORD } from "../setup/auth-request";
import { exportFiles } from "../setup/export-zip";
import { resetTestDatabase } from "../setup/reset-db";
import { cookieHeaders, createSignedInUser, createTeamWorkspace } from "../setup/users";

const db = database.getDb();
let cookie: string;
let userId: string;
let workspaceId: string;

beforeEach(async () => {
  await resetTestDatabase(db);
  ({ cookie, userId } = await createSignedInUser(db, "monitor-owner@example.com"));
  ({ id: workspaceId } = await db.workspace.findFirstOrThrow({ where: { ownerId: userId } }));
});

function browser(method: string, body?: unknown, session = cookie, path = "", origin = BASE_URL) {
  return new Request(`${BASE_URL}/api/v1/workspaces/${workspaceId}/herdr-monitoring${path}`, {
    method,
    headers: { cookie: session, origin, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function context(id = workspaceId, associationId?: string) {
  return { params: Promise.resolve({ id, associationId }) };
}

async function device() {
  const response = await enroll(browser("POST", { enroll: true }), context());
  expect(response.status).toBe(201);
  return (await response.json()).data as { id: string; credential: string };
}

async function submit(credential: string, data: unknown, status = 204) {
  const response = await intake(
    new Request(`${BASE_URL}/api/v1/herdr/intake`, {
      method: "POST",
      headers: { authorization: `Bearer ${credential}`, "content-type": "application/json" },
      body: JSON.stringify(data),
    }),
  );
  expect(response.status).toBe(status);
}

async function snapshot() {
  const response = await monitor(browser("GET"), context());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const raw = await response.text();
  return { raw, data: JSON.parse(raw).data as HerdrMonitoring };
}

async function project(scope = workspaceId, name = "Synthetic project") {
  return db.project.create({ data: { workspaceId: scope, name, creationKey: randomUUID() } });
}

async function projectMonitor(projectId: string) {
  const request = browser("GET", undefined, cookie, "?projectId=" + projectId);
  request.headers.set("x-expected-user-id", userId);
  const response = await monitor(request, context());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.has("set-cookie")).toBe(false);
  return (await response.json()).data as HerdrProjectMonitoring;
}

it.each([
  ["monitoring", monitor, ""],
  ["monitoring summary", monitor, "?deviceLimit=20"],
  ["targets", targets, "/targets?type=project"],
  ["devices", listDevices, ""],
] as const)("%s GET does not repair missing Personal setup", async (_name, read, path) => {
  const where = { userId };
  const expiresAt = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000);
  await db.session.updateMany({ where, data: { expiresAt } });
  const sessionCount = await db.session.count({ where });
  await db.workspaceMember.deleteMany({ where });
  await db.userPreferences.deleteMany({ where });

  const response = await read(browser("GET", undefined, cookie, path), context());
  expect.soft(response.status).toBe(404);
  expect.soft((await response.json()).error).toMatchObject({ code: "WORKSPACE_NOT_FOUND" });
  expect.soft(await db.workspaceMember.count({ where })).toBe(0);
  expect.soft(await db.userPreferences.count({ where })).toBe(0);
  expect.soft(await db.workspace.count({ where: { ownerId: userId } })).toBe(1);
  expect.soft(response.headers.getSetCookie().length).toBe(0);
  expect(await db.session.count({ where: { ...where, expiresAt } })).toBe(sessionCount);
});

it("reads the authorized monitor with missing preferences without creating them", async () => {
  await db.userPreferences.delete({ where: { userId } });
  await snapshot();
  expect(await db.userPreferences.count({ where: { userId } })).toBe(0);
});

it("repairs the Personal setup on device enrollment and sign-in", async () => {
  const where = { userId };
  await db.workspaceMember.deleteMany({ where });
  await db.userPreferences.deleteMany({ where });
  await device();
  expect(await db.workspaceMember.count({ where: { ...where, role: "OWNER" } })).toBe(1);
  expect(await db.userPreferences.count({ where })).toBe(1);

  await db.workspaceMember.deleteMany({ where });
  await db.userPreferences.deleteMany({ where });
  const response = await authRequest("/sign-in/email", {
    body: { email: "monitor-owner@example.com", password: PASSWORD },
    origin: BASE_URL,
  });
  expect(response.status).toBe(200);
  expect(await db.workspaceMember.count({ where: { ...where, role: "OWNER" } })).toBe(1);
  expect(await db.userPreferences.count({ where })).toBe(1);
});

it.each(["monitor_devices", "monitor_device"])(
  "%s leaves a browser session due for refresh to expire at its original time",
  async (tool) => {
    const enrolled = await device();
    const run = randomUUID();
    await submit(enrolled.credential, durableBaseline([run], Date.now() - 4000));
    await submit(enrolled.credential, durableBaseline([run], Date.now() - 2000, true));
    const { sessionId } = await requireAuth(cookieHeaders(cookie), { refresh: false });
    const now = Date.now();
    const expiresAt = new Date(now + 4_000);
    const where = { id: sessionId };
    await db.session.update({ where, data: { expiresAt } });

    const path = `/api/v1/workspaces/${workspaceId}/herdr-monitoring`;
    const list = tool === "monitor_devices";
    const query = list ? `deviceLimit=${herdrDeviceListLimit}` : `deviceId=${enrolled.id}`;
    const requests: { method: string | undefined; url: string | undefined; status: number }[] = [];
    const server = createServer(async (request, outgoing) => {
      const { method, url } = request;
      if (method !== "GET" || url !== `${path}?${query}`) {
        requests.push({ method, url, status: 404 });
        outgoing.writeHead(404).end();
        return;
      }
      const response = await monitor(
        new Request(new URL(url, BASE_URL), { headers: { cookie: request.headers.cookie ?? "" } }),
        context(),
      );
      requests.push({ method, url, status: response.status });
      outgoing.writeHead(response.status, Object.fromEntries(response.headers));
      outgoing.end(await response.text());
    });
    const listening = once(server, "listening");
    server.listen(0, "127.0.0.1");
    await listening;
    onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    async function read() {
      const frames = [
        {
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "herdr-session-test", version: "1" },
          },
        },
        { method: "notifications/initialized" },
        {
          id: 2,
          method: "tools/call",
          params: { name: tool, arguments: list ? {} : { deviceId: enrolled.id } },
        },
      ];
      const cli = fileURLToPath(new URL("../../../cli/src/workspace.ts", import.meta.url));
      const running = promisify(execFile)(
        process.execPath,
        [cli, "herdr", "mcp", "--server", origin, "--workspace", workspaceId],
        { env: { NODE_ENV: "test", DEVWS_MCP_SESSION_COOKIE: cookie }, timeout: 8_000 },
      );
      running.child.stdin!.end(
        frames.map((frame) => JSON.stringify({ jsonrpc: "2.0", ...frame })).join("\n") + "\n",
      );
      const { stdout, stderr } = await running;
      expect(stderr).toBe("");
      return stdout
        .trim()
        .split("\n")
        .map((reply) => JSON.parse(reply))
        .find(({ id }) => id === 2)?.result;
    }

    vi.useFakeTimers({ toFake: ["Date"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(now);
    await db.userPreferences.delete({ where: { userId } });
    expect(await read()).toMatchObject({
      isError: false,
      structuredContent: list
        ? { devices: [{ id: enrolled.id }] }
        : {
            device: {
              id: enrolled.id,
              activity: { byAgentType: { items: [{ sessions: 1, observations: 2 }] } },
            },
          },
    });
    expect
      .soft((await db.session.findUniqueOrThrow({ where })).expiresAt.getTime())
      .toBe(+expiresAt);

    expect(await db.userPreferences.count({ where: { userId } })).toBe(0);

    vi.setSystemTime(expiresAt.getTime() + 1);
    expect.soft(await read()).toEqual({
      content: [{ type: "text", text: '{"status":"unavailable"}' }],
      structuredContent: { status: "unavailable" },
      isError: true,
    });
    expect((await db.session.findUniqueOrThrow({ where })).expiresAt).toEqual(expiresAt);
    expect(requests).toEqual(
      [200, 401].map((status) => ({ method: "GET", url: `${path}?${query}`, status })),
    );
  },
);

it("uses receipt freshness and stream sequence, and shows bounded observations and gaps", async () => {
  const { id, credential } = await device();
  expect((await snapshot()).data.devices[0]).toMatchObject({
    freshness: "offline",
    coverage: "awaitingBaseline",
    readings: [],
    history: [],
    historyTruncated: false,
  });

  const base = herdrBaseline();
  const first = base.observations[0]!;
  await submit(credential, base);
  expect((await snapshot()).data.devices[0]).toMatchObject({
    freshness: "offline",
    coverage: "stale",
    lastHeartbeatAt: null,
  });
  const heartbeat = herdrSignal(base, 1);
  await submit(credential, heartbeat);
  await submit(
    credential,
    herdrObservation(
      base,
      first,
      2,
      "blocked",
      new Date().toISOString().replace(/\.\d+Z$/, ".000Z"),
    ),
  );
  await submit(credential, herdrObservation(base, first, 3, "working", base.sentAt));
  await db.$executeRaw`
    UPDATE "HerdrSubmission" SET "receivedAt" = clock_timestamp() - interval '30 seconds'
    WHERE "workspaceId" = ${workspaceId}::uuid AND "deviceId" = ${id}::uuid AND sequence = 3
  `;
  const live = (await snapshot()).data.devices[0]!;
  expect(live).toMatchObject({ freshness: "online", coverage: "current" });
  expect(
    live.readings.find((reading) => reading.agentSessionId === first.agentSessionId)?.status,
  ).toBe("working");
  expect(
    live.history.slice(0, 2).map((entry) => entry.kind === "observation" && entry.status),
  ).toEqual(["working", "blocked"]);

  await db.$executeRaw`UPDATE "HerdrDevice" SET "freshAt" = clock_timestamp() - interval '91 seconds' WHERE id = ${id}::uuid`;
  await submit(credential, heartbeat);
  expect((await snapshot()).data.devices[0]).toMatchObject({
    freshness: "offline",
    coverage: "stale",
    readings: live.readings,
  });
  await submit(credential, herdrSignal(base, 4, "gap"));
  expect((await snapshot()).data.devices[0]).toMatchObject({
    freshness: "offline",
    coverage: "stale",
    lastHeartbeatAt: null,
    history: [{ kind: "gap" }, ...live.history],
  });
  await submit(credential, herdrObservation(base, first, 5, "done", base.sentAt), 409);

  const next = herdrBaseline([], new Date().toISOString());
  await submit(credential, next);
  await submit(credential, herdrSignal(next, 1));
  const current = (await snapshot()).data.devices[0]!;
  expect(current).toMatchObject({ freshness: "online", coverage: "current", readings: [] });
  expect(current.history.slice(0, 2).map((entry) => entry.kind)).toEqual(["baseline", "gap"]);

  const burst = herdrBaseline(
    Array.from({ length: 60 }, () => randomUUID()),
    new Date(Date.now() + 100).toISOString(),
  );
  await submit(credential, burst);
  const bounded = (await snapshot()).data.devices[0]!;
  expect(bounded.readings).toHaveLength(60);
  expect(bounded.history).toHaveLength(50);
  expect(bounded.historyTruncated).toBe(true);
});

it("places the reconnect gap after all observations in the new baseline", async () => {
  const { credential } = await device();
  const previous = herdrBaseline([randomUUID(), randomUUID()]);
  await submit(credential, previous);

  const reconnect = {
    ...herdrBaseline([randomUUID(), randomUUID()], new Date().toISOString()),
    gapBeforeBaseline: true,
  };
  await submit(credential, reconnect);

  const { history } = (await snapshot()).data.devices[0]!;
  expect(history.map(({ kind, streamId }) => [kind, streamId])).toEqual([
    ["baseline", reconnect.streamId],
    ["observation", reconnect.streamId],
    ["observation", reconnect.streamId],
    ["gap", reconnect.streamId],
    ["baseline", previous.streamId],
    ["observation", previous.streamId],
    ["observation", previous.streamId],
  ]);
});

it("links each type, serializes duplicate attempts, and unlinks only the selected server ID", async () => {
  const { id, credential } = await device();
  const base = herdrBaseline();
  await submit(credential, base);
  await submit(credential, herdrSignal(base, 1));

  const { id: projectId } = await project();
  const { id: taskId } = await db.task.create({
    data: {
      workspaceId,
      projectId,
      title: "<b>Fixture task</b>",
      type: "FEATURE",
      creationKey: randomUUID(),
    },
  });
  const requestKey = randomUUID();
  await db.projectTimerRequest.create({
    data: {
      workspaceId,
      projectId,
      requestKey,
      inputRevision: 0,
      action: "start",
      gitCheckoutState: "named",
      gitBranch: "SENSITIVE_local_branch",
    },
  });
  const stoppedAt = new Date("2026-12-17T13:07:20.924Z");
  const { id: workSessionId } = await db.completedTimerSession.create({
    data: { workspaceId, projectId, startRequestKey: requestKey, stoppedAt },
  });
  const secondRequestKey = randomUUID();
  await db.projectTimerRequest.create({
    data: {
      workspaceId,
      projectId,
      requestKey: secondRequestKey,
      inputRevision: 0,
      action: "start",
    },
  });
  const secondStoppedAt = new Date("2026-12-17T13:07:51.123Z");
  const { id: secondSessionId } = await db.completedTimerSession.create({
    data: { workspaceId, projectId, startRequestKey: secondRequestKey, stoppedAt: secondStoppedAt },
  });
  const agent = {
    deviceId: id,
    streamId: base.streamId,
    agentSessionId: base.observations[0]!.agentSessionId,
  };
  const second = { ...agent, agentSessionId: base.observations[1]!.agentSessionId };
  const write = (target: HerdrLinkInput["target"], source = agent) =>
    link(browser("POST", { agent: source, target }), context());

  const duplicate = await Promise.all(
    Array.from({ length: 5 }, () => write({ type: "project", projectId })),
  );
  expect(duplicate.map((response) => response.status).sort()).toEqual([201, 409, 409, 409, 409]);
  expect((await write({ type: "task", projectId, taskId })).status).toBe(201);
  expect((await write({ type: "workSession", projectId, workSessionId })).status).toBe(201);
  expect((await write({ type: "workSession", projectId, workSessionId }, second)).status).toBe(201);

  const report = await history(
    new Request(
      `${BASE_URL}/api/v1/workspaces/${workspaceId}/herdr-history?groupBy=project&projectId=${projectId}`,
      { headers: { cookie } },
    ),
    context(),
  );
  expect((await report.json()).data).toMatchObject({
    totals: { sessions: 2 },
    groups: [{ key: projectId, totals: { sessions: 2 } }],
  });
  const scoped = await projectMonitor(projectId);
  expect(scoped.devices).toMatchObject([{ id, readingsTruncated: false }]);
  expect(scoped.devices[0]!.readings).toHaveLength(2);
  expect(scoped.associations.map((a) => a.target.type).sort()).toEqual([
    "project",
    "task",
    "workSession",
    "workSession",
  ]);

  const taskOptions = async () => {
    const response = await targets(
      browser("GET", undefined, cookie, `/targets?type=task&search=${taskId}`),
      context(),
    );
    expect(response.status).toBe(200);
    return (await response.json()).data.items;
  };
  expect(await taskOptions()).toHaveLength(1);
  await updateTask(
    { authMethod: "session", userId, sessionId: randomUUID() },
    workspaceId,
    projectId,
    taskId,
    { revision: 0, archive: true },
  );
  expect(await taskOptions()).toEqual([]);
  expect((await write({ type: "task", projectId, taskId }, second)).status).toBe(409);

  const raw = await snapshot();
  const digest = createHash("sha256").update(credential.split(".")[2]!).digest("hex");
  for (const value of [
    credential,
    digest,
    "SENSITIVE_local_branch",
    "credentialDigest",
    "observationId",
    "submissionId",
  ]) {
    expect(raw.raw.includes(value)).toBe(false);
  }
  expect(raw.data.associations).toHaveLength(4);
  expect(raw.data.associations).toContainEqual(
    expect.objectContaining({
      agent,
      target: { type: "task", projectId, taskId },
      archived: true,
    }),
  );
  expect(raw.data.associations.find(({ target }) => target.type === "task")?.label).toContain(
    "<b>Fixture task</b>",
  );
  const list = await targets(
    browser("GET", undefined, cookie, "/targets?type=workSession&search=Synthetic"),
    context(),
  );
  const { items } = (await list.json()).data;
  expect(items).toEqual([
    {
      target: { type: "workSession", projectId, workSessionId },
      projectColor: null,
      projectIcon: null,
      label: `Synthetic project / ${stoppedAt.toISOString()}`,
    },
    {
      target: { type: "workSession", projectId, workSessionId: secondSessionId },
      projectColor: null,
      projectIcon: null,
      label: `Synthetic project / ${secondStoppedAt.toISOString()}`,
    },
  ]);
  async function searchSession(search: string) {
    const query = new URLSearchParams({ type: "workSession", search });
    const response = await targets(
      browser("GET", undefined, cookie, `/targets?${query}`),
      context(),
    );
    expect(response.status).toBe(200);
    return (await response.json()).data.items;
  }
  const displayedTime = "17 Dec 2026, 13:07 UTC";
  expect(await searchSession(displayedTime)).toEqual(items);
  expect(
    await searchSession(`Synthetic project / ${displayedTime} · ID ${workSessionId.slice(-8)}`),
  ).toEqual([items[0]]);
  expect(
    await searchSession(`Synthetic project / ${displayedTime} · ID ${secondSessionId.slice(-8)}`),
  ).toEqual([items[1]]);
  expect(await searchSession(stoppedAt.toISOString())).toEqual([items[0]]);

  const selected = raw.data.associations.find(
    ({ target, agent: source }) =>
      target.type === "workSession" && source.agentSessionId === agent.agentSessionId,
  )!;
  expect((await unlink(browser("DELETE", {}), context(workspaceId, selected.id))).status).toBe(200);
  expect((await unlink(browser("DELETE", {}), context(workspaceId, selected.id))).status).toBe(404);

  // A lookalike with even the same opaque session ID cannot inherit a prior stream's links.
  const next = herdrBaseline([agent.agentSessionId], new Date().toISOString());
  await submit(credential, next);
  expect((await write({ type: "workSession", projectId, workSessionId })).status).toBe(409);
  expect(
    (
      await write(
        { type: "workSession", projectId, workSessionId },
        { ...agent, streamId: next.streamId },
      )
    ).status,
  ).toBe(409);
  await submit(credential, herdrSignal(next, 1));
  const after = (await snapshot()).data;
  expect(after.associations).toEqual(raw.data.associations.filter(({ id }) => id !== selected.id));
  expect(after.associations.every(({ agent }) => agent.streamId !== next.streamId)).toBe(true);
  expect(await projectMonitor(projectId)).toMatchObject({ devices: [], associations: [] });
});

it.each([true, false])(
  "saves the link type from the current reading only (current reading: %s)",
  async (hasCurrentReading) => {
    const { id: deviceId, credential } = await device();
    const base = herdrBaseline([randomUUID()]);
    const source = base.observations[0]!;
    if (!hasCurrentReading) base.observations = [];
    await submit(credential, base);
    await submit(credential, herdrSignal(base, 1));
    const previous = herdrObservationBatch(base, [{ ...source, agentType: "pi" }], 2, "working");
    const latest = herdrObservationBatch(
      base,
      [
        { ...source, agentType: "unknown", order: 1 },
        { ...source, agentType: "claude", order: 2 },
      ],
      3,
      "working",
    );
    if (!hasCurrentReading) {
      const earlier = new Date(Date.parse(base.sentAt) - 1).toISOString();
      for (const sample of [...previous.observations, ...latest.observations]) {
        sample.observedAt = earlier;
      }
    }
    await submit(credential, previous);
    await submit(credential, latest);
    expect(await db.herdrAgentState.count({ where: { deviceId } })).toBe(hasCurrentReading ? 1 : 0);

    const agent = { deviceId, streamId: base.streamId, agentSessionId: source.agentSessionId };
    const target = { type: "project", projectId: (await project()).id };
    const queries: string[] = [];
    const client = db.$extends({
      query: {
        async $queryRaw({ args, query }) {
          queries.push((args as unknown as { text: string }).text);
          return query(args);
        },
      },
    });
    const connection = vi
      .spyOn(database, "getDb")
      .mockReturnValue(client as unknown as PrismaClient);
    const response = await link(browser("POST", { agent, target }), context()).finally(() =>
      connection.mockRestore(),
    );
    expect(response.status).toBe(201);
    expect(queries.some((sql) => sql.includes('"HerdrAgentState"'))).toBe(true);
    expect(queries.some((sql) => sql.includes('"HerdrSubmission"'))).toBe(false);
    const { id } = (await response.json()).data;
    const savedType = hasCurrentReading ? "claude" : null;
    expect(await db.herdrAssociation.findUniqueOrThrow({ where: { id } })).toMatchObject({
      agentType: savedType,
    });

    const principal = { authMethod: "session", userId, sessionId: randomUUID() } as const;
    async function checkType(agentType: string | null) {
      const result = await getHerdrMonitoringPageData(principal, workspaceId, {});
      expect(result.linkAgentTypes).toEqual(agentType ? { [id]: agentType } : {});
      expect(result.data.associations).toEqual([
        {
          id,
          agent,
          target,
          label: "Synthetic project",
          projectColor: null,
          projectIcon: null,
          archived: false,
        },
      ]);
    }
    await checkType(savedType);
    await submit(
      credential,
      herdrObservationBatch(base, [{ ...source, agentType: "opencode" }], 4, "working"),
    );
    await checkType("opencode");

    const next = herdrBaseline([source.agentSessionId], new Date().toISOString());
    next.observations[0]!.agentType = "pi";
    await submit(credential, next);
    await submit(credential, herdrSignal(next, 1));
    await checkType(savedType);
  },
);

it("checks a known identity without reading later receipts", async () => {
  const { id: deviceId, credential } = await device();
  const base = herdrBaseline([randomUUID(), randomUUID()]);
  const source = base.observations[0]!;
  base.observations = [];
  await submit(credential, base);
  await submit(credential, herdrSignal(base, 1));
  const early = herdrObservationBatch(base, [{ ...source, agentType: "pi" }], 2, "working");
  early.observations[0]!.observedAt = new Date(Date.parse(base.sentAt) - 1).toISOString();
  await submit(credential, early);
  expect(await db.herdrAgentState.count({ where: { deviceId } })).toBe(0);

  const other = { ...source, agentSessionId: randomUUID() };
  for (let sequence = 3; sequence <= 72; sequence++) {
    await submit(
      credential,
      sequence % 12 === 0
        ? herdrSignal(base, sequence)
        : herdrObservationBatch(
            base,
            [{ ...other, agentSessionId: randomUUID() }],
            sequence,
            "working",
          ),
    );
  }
  expect(await db.herdrSubmission.count({ where: { deviceId } })).toBe(73);

  const agent = { deviceId, streamId: base.streamId, agentSessionId: source.agentSessionId };
  const target = { type: "project", projectId: (await project()).id };
  expect((await link(browser("POST", { agent, target }), context())).status).toBe(201);

  // Count actual heap rows read by the guard, including the negative lookup.
  // The baseline check can read one receipt. The identity lookup reads at most one row.
  const warmup = await project(workspaceId, "Plan warmup project");
  const second = await project(workspaceId, "Second project");
  await db.$transaction(async (tx) => {
    const insert = (agentSessionId: string, projectId = second.id) => tx.$executeRaw`
      INSERT INTO "HerdrAssociation" ("workspaceId", "userId", "deviceId", "streamId",
          "agentSessionId", "projectId")
      VALUES (${workspaceId}::uuid, ${userId}::uuid, ${deviceId}::uuid, ${base.streamId}::uuid,
          ${agentSessionId}::uuid, ${projectId}::uuid)
    `;
    // Prepare a generic sequential-scan plan on this connection, as an earlier request can do.
    await tx.$executeRaw`SET LOCAL plan_cache_mode = force_generic_plan`;
    await tx.$executeRaw`SET LOCAL enable_seqscan = on`;
    await tx.$executeRaw`SET LOCAL enable_indexscan = off`;
    await tx.$executeRaw`SET LOCAL enable_indexonlyscan = off`;
    await tx.$executeRaw`SET LOCAL enable_bitmapscan = off`;
    await tx.$executeRaw`DISCARD PLANS`;
    expect(await insert(source.agentSessionId, warmup.id)).toBe(1);

    // Test the indexed plan. The new planner settings do not invalidate cached plans.
    await tx.$executeRaw`SET LOCAL enable_indexscan = on`;
    await tx.$executeRaw`SET LOCAL enable_indexonlyscan = on`;
    await tx.$executeRaw`SET LOCAL enable_bitmapscan = on`;
    await tx.$executeRaw`SET LOCAL enable_seqscan = off`;
    await tx.$executeRaw`DISCARD PLANS`;
    const readCounts = () => tx.$queryRaw<{ table: string; rows: number }[]>`
      SELECT relname AS "table", (seq_tup_read + idx_tup_fetch)::int AS rows
      FROM pg_stat_xact_user_tables
      WHERE relname IN ('HerdrSubmission', 'HerdrAgentIdentity') AND schemaname = current_schema()
      ORDER BY relname
    `;
    const before = await readCounts();
    expect(await insert(source.agentSessionId)).toBe(1);
    expect(await insert(randomUUID())).toBe(0);
    const after = await readCounts();
    expect(after).toHaveLength(2);
    for (const [index, read] of after.entries()) {
      expect(read.rows - before[index]!.rows, read.table).toBeLessThanOrEqual(2);
    }
  });
});

it("keeps the last accepted identity by sequence and batch position across streams", async () => {
  const { id: deviceId, credential } = await device();
  const base = herdrBaseline([randomUUID()]);
  const source = base.observations[0]!;
  await submit(credential, base);
  await submit(credential, herdrSignal(base, 1));
  const earlier = new Date(Date.parse(base.sentAt) - 1).toISOString();
  const accepted = herdrObservationBatch(
    base,
    [
      { ...source, agentType: "pi" },
      { ...source, agentType: "claude", order: 2 },
    ],
    2,
    "working",
  );
  for (const sample of accepted.observations) sample.observedAt = earlier;
  await submit(credential, accepted);
  await submit(credential, accepted);

  const identity = (streamId: string) =>
    db.herdrAgentIdentity.findUniqueOrThrow({
      where: {
        workspaceId_deviceId_streamId_agentSessionId: {
          workspaceId,
          deviceId,
          streamId,
          agentSessionId: source.agentSessionId,
        },
      },
    });
  expect(await identity(base.streamId)).toMatchObject({
    agentType: "claude",
    sequence: 2,
    position: 2,
  });
  expect(await db.herdrAgentState.findFirstOrThrow({ where: { deviceId } })).toMatchObject({
    agentType: "codex",
  });

  await submit(
    credential,
    herdrObservationBatch(base, [{ ...source, agentType: "unknown" }], 4, "working"),
    409,
  );
  await submit(
    credential,
    herdrObservationBatch(base, [{ ...source, agentType: "unknown" }], 2, "working"),
    409,
  );
  expect(await identity(base.streamId)).toMatchObject({
    agentType: "claude",
    sequence: 2,
    position: 2,
  });
  const latest = herdrObservationBatch(base, [{ ...source, agentType: "opencode" }], 3, "working");
  latest.observations[0]!.observedAt = earlier;
  await submit(credential, latest);
  expect(await identity(base.streamId)).toMatchObject({
    agentType: "opencode",
    sequence: 3,
    position: 1,
  });

  const next = herdrBaseline([source.agentSessionId], new Date().toISOString());
  await submit(credential, next);
  await submit(credential, herdrSignal(next, 1));
  expect(await identity(next.streamId)).toMatchObject({
    agentType: "codex",
    sequence: 0,
    position: 1,
  });
  expect(await identity(base.streamId)).toMatchObject({
    agentType: "opencode",
    sequence: 3,
    position: 1,
  });
  await submit(
    credential,
    herdrObservationBatch(base, [{ ...source, agentType: "unknown" }], 4, "working"),
    409,
  );
  expect(await identity(base.streamId)).toMatchObject({
    agentType: "opencode",
    sequence: 3,
    position: 1,
  });
});

it("uses a linked agent's current type outside the displayed reading limit", async () => {
  const { id: deviceId, credential } = await device();
  const agentSessionId = "ffffffff-ffff-4fff-bfff-ffffffffffff";
  const base = herdrBaseline([agentSessionId]);
  await submit(credential, base);
  await submit(credential, herdrSignal(base, 1));
  const agent = { deviceId, streamId: base.streamId, agentSessionId };
  const target = { type: "project", projectId: (await project()).id };
  const response = await link(browser("POST", { agent, target }), context());
  expect(response.status).toBe(201);
  const { id } = (await response.json()).data;

  const otherAgents = herdrBaseline(
    Array.from(
      { length: 256 },
      (_, index) => `00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`,
    ),
  ).observations;
  await submit(credential, herdrObservationBatch(base, otherAgents, 2, "working"));
  await submit(
    credential,
    herdrObservationBatch(base, [{ ...base.observations[0]!, agentType: "pi" }], 3, "working"),
  );
  const principal = { authMethod: "session", userId, sessionId: randomUUID() } as const;
  const { data, linkAgentTypes } = await getHerdrMonitoringPageData(principal, workspaceId, {});
  expect(data.devices[0]!.readingsTruncated).toBe(true);
  expect(
    data.devices[0]!.readings.some((reading) => reading.agentSessionId === agentSessionId),
  ).toBe(false);
  expect(linkAgentTypes).toEqual({ [id]: "pi" });

  const other = await project(workspaceId, "Other project");
  const source = { workspaceId, userId, ...agent };
  const linkOthers = (projectId: string) =>
    db.herdrAssociation.createMany({
      data: otherAgents.map(({ agentSessionId }) => ({ ...source, agentSessionId, projectId })),
    });
  await linkOthers(other.id);
  const scoped = await projectMonitor(target.projectId);
  expect(scoped).toMatchObject({
    devicesTruncated: false,
    associationsTruncated: false,
    associations: [{ id }],
    devices: [
      {
        id: deviceId,
        readingsTruncated: false,
        readings: [{ agentSessionId, agentType: "pi", profile: null }],
      },
    ],
  });
  expect(JSON.stringify(scoped)).not.toContain(other.name);
  await linkOthers(target.projectId);
  const full = await projectMonitor(target.projectId);
  expect(full.associationsTruncated).toBe(true);
  expect(full.associations).toHaveLength(50);
  expect(full.devices[0]!.readingsTruncated).toBe(true);
  expect(full.devices[0]!.readings).toHaveLength(256);
});

it("loads links from 100 previous streams without a historical type lookup", async () => {
  const { id: deviceId } = await device();
  const { id: projectId } = await project();
  const agentSessionId = randomUUID();
  const startedAt = Date.now() - 3_000;
  const expectedTypes: Record<string, string> = {};
  async function startStream(index: number, save: boolean) {
    const base = herdrBaseline([agentSessionId], new Date(startedAt + index).toISOString());
    const observation = base.observations[0]!;
    observation.agentType = index % 2 ? "claude" : "codex";
    for (const receipt of [base, herdrSignal(base, 1)]) {
      await db.herdrSubmission.create({
        data: {
          workspaceId,
          deviceId,
          submissionId: receipt.submissionId,
          streamId: receipt.streamId,
          sequence: receipt.sequence,
          kind: receipt.kind,
          sentAt: new Date(receipt.sentAt),
          observations: "observations" in receipt ? receipt.observations : [],
          digest: Buffer.alloc(32),
          gapBeforeBaseline: false,
        },
      });
    }
    if (save) {
      const agentType = index === 0 ? null : observation.agentType;
      const { id } = await db.herdrAssociation.create({
        data: {
          workspaceId,
          userId,
          projectId,
          deviceId,
          agentSessionId,
          streamId: base.streamId,
          agentType,
        },
      });
      if (agentType) expectedTypes[id] = agentType;
    }
  }
  const principal = { authMethod: "session", userId, sessionId: randomUUID() } as const;
  async function load(count: number, deviceFilter = false) {
    const queries: string[] = [];
    const client = db.$extends({
      query: {
        async $queryRaw({ args, query }) {
          queries.push((args as unknown as { text: string }).text);
          return query(args);
        },
      },
    });
    const connection = vi
      .spyOn(database, "getDb")
      .mockReturnValueOnce(client as unknown as PrismaClient);
    try {
      const result = await getHerdrMonitoringPageData(
        principal,
        workspaceId,
        deviceFilter ? { deviceId } : {},
      );
      expect(result.data.associations).toHaveLength(count);
      expect(result.linkAgentTypes).toEqual(
        Object.fromEntries(
          result.data.associations.flatMap(({ id }) =>
            expectedTypes[id] ? [[id, expectedTypes[id]]] : [],
          ),
        ),
      );
      expect(queries.some((sql) => sql.includes("jsonb_array_elements"))).toBe(false);
      expect(queries.some((sql) => sql.includes("observations @>"))).toBe(false);
      expect(queries.some((sql) => sql.includes('"HerdrAssociation"'))).toBe(true);
      return queries;
    } finally {
      connection.mockRestore();
    }
  }

  await startStream(0, true);
  await startStream(1, false);
  const control = await load(1);
  for (let index = 2; index <= 100; index++) await startStream(index, true);
  await startStream(101, false);
  expect(await load(100)).toEqual(control);
  await load(50, true);
});

it.each([
  { type: "project", name: "Monthly customer billing reconciliation for the Western region" },
  { type: "task", name: "Monthly customer billing reconciliation for the Western region" },
  { type: "project", name: "Alpha  East\nRegion" },
  { type: "task", name: "Alpha  East\nRegion", title: "Build  now\nthen\ttest" },
])(
  "finds a $type by its label, reference, or ID in the current workspace ($name)",
  async ({ type, name, title = "Build" }) => {
    const outsider = await createSignedInUser(db, "monitor-search-outsider@example.com");
    const foreign = await db.workspace.findFirstOrThrow({ where: { ownerId: outsider.userId } });
    const own = await project(workspaceId, name);
    await db.project.update({ where: { id: own.id }, data: { color: "mint", icon: "orbit" } });
    const duplicate = await project(workspaceId, name);
    const other = await project(foreign.id, name);
    const label = type === "task" ? `${name} / ${title}` : name;

    async function makeTarget(project: { id: string; workspaceId: string }) {
      if (type === "project") return { type, projectId: project.id };
      const { id: taskId } = await db.task.create({
        data: {
          workspaceId: project.workspaceId,
          projectId: project.id,
          title,
          type: "FEATURE",
          creationKey: randomUUID(),
        },
      });
      return { type, projectId: project.id, taskId };
    }
    const ownTarget = await makeTarget(own);
    const duplicateTarget = await makeTarget(duplicate);
    const foreignTarget = await makeTarget(other);
    const ownId = ownTarget.taskId ?? ownTarget.projectId;
    const foreignId = foreignTarget.taskId ?? foreignTarget.projectId;

    async function search(search: string) {
      const query = new URLSearchParams({ type, search });
      const response = await targets(
        browser("GET", undefined, cookie, `/targets?${query}`),
        context(),
      );
      expect(response.status).toBe(200);
      return (await response.json()).data.items;
    }

    const named = await search(label);
    expect(named).toHaveLength(2);
    expect(named).toEqual(
      expect.arrayContaining([
        { target: ownTarget, label, projectColor: "mint", projectIcon: "orbit" },
        { target: duplicateTarget, label, projectColor: null, projectIcon: null },
      ]),
    );
    const displayedLabel = label.replace(/\s+/g, " ");
    for (const query of new Set([
      `${label} · ID ${ownId}`,
      `${displayedLabel} · ID ${ownId}`,
      ` \t${displayedLabel}\t ·\nID \u00a0${ownId} \n`,
      ownId.toUpperCase(),
    ])) {
      expect(await search(query)).toEqual([
        { target: ownTarget, label, projectColor: "mint", projectIcon: "orbit" },
      ]);
    }
    for (const query of new Set([
      `${label} · ID ${foreignId}`,
      `${displayedLabel} · ID ${foreignId}`,
      foreignId,
    ])) {
      expect(await search(query)).toEqual([]);
    }
  },
);

it("checks current access on reads, options, writes and removal", async () => {
  const outsider = await createSignedInUser(db, "monitor-outsider@example.com");
  const foreign = await db.workspace.findFirstOrThrow({ where: { ownerId: outsider.userId } });
  const team = await createTeamWorkspace(db, userId, [{ userId: outsider.userId, role: "MEMBER" }]);
  const { id, credential } = await device();
  const base = herdrBaseline();
  await submit(credential, base);
  await submit(credential, herdrSignal(base, 1));
  await submit(
    credential,
    herdrObservation(base, base.observations[0]!, 2, "blocked", new Date().toISOString()),
  );
  expect((await snapshot()).data.devices[0]?.attention).toHaveLength(1);
  const own = await project();
  const other = await project(foreign.id, "Foreign private label");
  const agent = {
    deviceId: id,
    streamId: base.streamId,
    agentSessionId: base.observations[0]!.agentSessionId,
  };
  const input = { agent, target: { type: "project", projectId: own.id } };
  const saved = await link(browser("POST", input), context());
  expect(saved.status).toBe(201);
  const linkId = (await saved.json()).data.id as string;
  for (const id of [other.id, randomUUID()]) {
    expect(await projectMonitor(id)).toEqual({
      checkedAt: expect.any(String),
      devices: [],
      associations: [],
      devicesTruncated: false,
      associationsTruncated: false,
    });
  }
  const filter = "?projectId=" + own.id;
  const cursor = [id, base.streamId, base.sentAt, 1, 1, agent.agentSessionId].join("~");
  for (const option of [
    "deviceId=" + id,
    "deviceLimit=1",
    "profiles=true",
    "olderAlerts=" + cursor,
    "newerAlerts=" + cursor,
  ]) {
    expect(
      (await monitor(browser("GET", undefined, cookie, filter + "&" + option), context())).status,
    ).toBe(400);
  }

  for (const [session, workspace, status] of [
    [outsider.cookie, workspaceId, 404],
    [outsider.cookie, team, 403],
    [cookie, team, 404],
    [cookie, foreign.id, 404],
  ] as const) {
    expect((await monitor(browser("GET", undefined, session), context(workspace))).status).toBe(
      status,
    );
    expect(
      (
        await targets(
          browser("GET", undefined, session, "/targets?type=project"),
          context(workspace),
        )
      ).status,
    ).toBe(status);
    expect((await link(browser("POST", input, session), context(workspace))).status).toBe(status);
    expect((await unlink(browser("DELETE", {}, session), context(workspace, linkId))).status).toBe(
      status,
    );
  }

  await db.workspaceMember.delete({
    where: { workspaceId_userId: { workspaceId: team, userId: outsider.userId } },
  });
  expect((await monitor(browser("GET", undefined, outsider.cookie), context(team))).status).toBe(
    404,
  );
  expect(
    (
      await targets(
        browser("GET", undefined, outsider.cookie, "/targets?type=project"),
        context(team),
      )
    ).status,
  ).toBe(404);
  expect((await link(browser("POST", input, outsider.cookie), context(team))).status).toBe(404);
  expect(
    (
      await monitor(
        new Request(BASE_URL, { headers: { authorization: `Bearer ${credential}` } }),
        context(),
      )
    ).status,
  ).toBe(401);
  expect(
    (await link(browser("POST", input, cookie, "", "https://elsewhere.example"), context())).status,
  ).toBe(403);
  expect(
    (
      await link(
        browser("POST", { ...input, target: { type: "project", projectId: other.id } }),
        context(),
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await link(
        browser(
          "POST",
          { ...input, target: { type: "project", projectId: other.id } },
          outsider.cookie,
        ),
        context(foreign.id),
      )
    ).status,
  ).toBe(409);
  expect(
    (await unlink(browser("DELETE", {}, outsider.cookie), context(foreign.id, linkId))).status,
  ).toBe(404);

  const task = await db.task.create({
    data: {
      workspaceId,
      projectId: own.id,
      title: "Archived task",
      archivedAt: new Date(),
      type: "BUG",
      creationKey: randomUUID(),
    },
  });
  const archivedTask = await link(
    browser("POST", { agent, target: { type: "task", projectId: own.id, taskId: task.id } }),
    context(),
  );
  expect(archivedTask.status).toBe(409);
  await db.project.update({ where: { id: own.id }, data: { archivedAt: new Date() } });
  expect((await link(browser("POST", input), context())).status).toBe(409);
  expect((await unlink(browser("DELETE", {}), context(workspaceId, linkId))).status).toBe(409);
  const options = await targets(
    browser("GET", undefined, cookie, "/targets?type=project"),
    context(),
  );
  expect((await options.json()).data.items).toEqual([]);
  const result = await snapshot();
  expect(result.data.associations).toMatchObject([{ id: linkId, archived: true }]);
  expect(result.raw).not.toContain("Foreign private label");
});

it("marks one live attention transition under concurrent intake, retries and replay", async () => {
  const { id, credential } = await device();
  const base = herdrBaseline();
  const first = base.observations[0]!;
  const second = base.observations[1]!;
  const event = (sequence: number, status: typeof first.status, offset: number, source = first) =>
    herdrObservation(
      base,
      source,
      sequence,
      status,
      new Date(Date.parse(base.sentAt) + offset).toISOString(),
    );

  await submit(credential, base);
  await submit(credential, event(1, "blocked", 100), 204);
  await submit(credential, herdrSignal(base, 2));
  expect((await snapshot()).data.devices[0]?.attention).toEqual([]);

  await submit(credential, event(3, "working", 200), 204);
  const blocked = event(4, "blocked", 300);
  await submit(credential, event(5, "blocked", 400), 409);
  await Promise.all(Array.from({ length: 5 }, () => submit(credential, blocked)));
  const [receipt] = await db.$queryRaw<{ id: string; attentionPositions: number[] }[]>`
    SELECT id, "attentionPositions" FROM "HerdrSubmission" WHERE "deviceId" = ${id}::uuid AND sequence = 4
  `;
  expect(receipt?.attentionPositions).toEqual([1]);
  const { raw, data } = await snapshot();
  expect(data.devices[0]?.attention).toEqual([
    {
      receiptId: receipt!.id,
      agentSessionId: first.agentSessionId,
      agentType: "codex",
      observedAt: blocked.observations[0].observedAt,
    },
  ]);
  expect(raw).not.toContain(blocked.observations[0].observationId);
  expect(raw).not.toContain(blocked.submissionId);

  await submit(credential, event(5, "blocked", 400));
  await submit(credential, event(6, "blocked", 450, second));
  expect((await snapshot()).data.devices[0]?.attention).toEqual(data.devices[0]?.attention);
  const replay = { ...blocked, submissionId: randomUUID(), sequence: 7 };
  await submit(credential, replay, 409);
  expect((await snapshot()).data.devices[0]?.attention).toEqual(data.devices[0]?.attention);
  await submit(credential, {
    ...replay,
    observations: [{ ...blocked.observations[0], observationId: randomUUID() }],
  });
  expect((await snapshot()).data.devices[0]?.attention).toEqual(data.devices[0]?.attention);
  const marks = () => db.$queryRaw<{ sequence: number }[]>`
    SELECT sequence FROM "HerdrSubmission" WHERE "deviceId" = ${id}::uuid
      AND cardinality("attentionPositions") > 0 ORDER BY sequence
  `;
  expect(await marks()).toEqual([{ sequence: 4 }]);

  await submit(credential, event(8, "done", 600));
  await submit(credential, event(9, "idle", 700));
  await submit(credential, event(10, "unknown", 800));
  await submit(credential, event(11, "blocked", 900));
  await submit(credential, event(12, "working", 1000));
  await submit(credential, event(13, "blocked", 1100));
  expect((await snapshot()).data.devices[0]?.attention).toHaveLength(1);
  await db.$executeRaw`
    UPDATE "HerdrDevice" SET "freshAt" = clock_timestamp() - interval '90 seconds' WHERE id = ${id}::uuid
  `;
  expect((await snapshot()).data.devices[0]?.attention).toEqual([]);

  await submit(credential, herdrSignal(base, 14, "gap"));
  const reconnect = herdrBaseline([first.agentSessionId], new Date().toISOString());
  reconnect.observations[0]!.status = "blocked";
  await submit(credential, reconnect);
  await submit(credential, herdrSignal(reconnect, 1));
  await submit(credential, blocked);
  await submit(
    credential,
    herdrObservation(reconnect, reconnect.observations[0]!, 2, "blocked", new Date().toISOString()),
  );
  expect((await snapshot()).data.devices[0]?.attention).toEqual([]);
  expect(await marks()).toEqual([{ sequence: 4 }, { sequence: 13 }]);
  expect((await snapshot()).data.devices[0]?.activity.byAgentType[0]?.attentionEvents).toBe(2);
});

it("offers a return from an empty older alert page only while newer alerts exist", async () => {
  const { credential } = await device();
  const base = herdrBaseline(Array.from({ length: 21 }, () => randomUUID()));
  for (const observation of base.observations) observation.status = "working";
  await submit(credential, base);
  await submit(credential, herdrSignal(base, 1));
  await submit(credential, herdrObservationBatch(base, base.observations, 2, "blocked"));

  async function readPage(query: URLSearchParams) {
    const response = await monitor(browser("GET", undefined, cookie, `?${query}`), context());
    expect(response.status).toBe(200);
    return ((await response.json()).data as HerdrMonitoring).devices[0]!;
  }

  const first = (await snapshot()).data.devices[0]!;
  expect(first.attention).toHaveLength(20);
  expect(first.olderAlertCursor).not.toBeNull();
  const olderQuery = new URLSearchParams({ olderAlerts: first.olderAlertCursor! });
  const older = await readPage(olderQuery);
  expect(older.attention.map(({ agentSessionId }) => agentSessionId)).toEqual([
    base.observations[0]!.agentSessionId,
  ]);

  // Keep only the alert at the requested cursor boundary.
  await submit(
    credential,
    herdrObservationBatch(base, [base.observations[0]!, ...base.observations.slice(2)], 3, "idle"),
  );
  const empty = await readPage(olderQuery);
  expect(empty).toMatchObject({ attention: [], olderAlertCursor: null });
  expect(empty.newerAlertCursor).not.toBeNull();
  const returned = await readPage(new URLSearchParams({ newerAlerts: empty.newerAlertCursor! }));
  expect(returned.attention.map(({ agentSessionId }) => agentSessionId)).toEqual([
    base.observations[1]!.agentSessionId,
  ]);

  await submit(credential, herdrObservationBatch(base, [base.observations[1]!], 4, "idle"));
  expect(await readPage(olderQuery)).toMatchObject({
    coverage: "current",
    attention: [],
    olderAlertCursor: null,
    newerAlertCursor: null,
  });
});

it("includes project activity only while a matching scoped target link exists", async () => {
  const { id, credential } = await device();
  const base = herdrBaseline([randomUUID()]);
  await submit(credential, base);
  await submit(credential, herdrSignal(base, 1));
  const { id: projectId } = await project(workspaceId, "Private summary project");
  const task = await db.task.create({
    data: {
      workspaceId,
      projectId,
      title: "Private summary task",
      type: "BUG",
      creationKey: randomUUID(),
    },
  });
  const agent = {
    deviceId: id,
    streamId: base.streamId,
    agentSessionId: base.observations[0]!.agentSessionId,
  };
  const create = (target: HerdrLinkInput["target"]) =>
    link(browser("POST", { agent, target }), context());

  const direct = await create({ type: "project", projectId });
  const viaTask = await create({ type: "task", projectId, taskId: task.id });
  expect(direct.status).toBe(201);
  expect(viaTask.status).toBe(201);
  const { id: linkId } = (await direct.json()).data;
  const before = (await snapshot()).data.devices[0]!.activity;
  expect(before.byProject).toEqual([
    {
      projectId,
      label: "Private summary project",
      projectColor: null,
      projectIcon: null,
      byAgentType: before.byAgentType,
    },
  ]);
  expect(before.byProject[0]?.byAgentType[0]?.sessions).toBe(1);
  expect((await snapshot()).data.associations[0]).toMatchObject({
    projectColor: null,
    projectIcon: null,
  });
  await db.project.update({ where: { id: projectId }, data: { color: "mint", icon: "orbit" } });
  const updated = (await snapshot()).data;
  expect(updated.devices[0]?.activity.byProject[0]).toMatchObject({
    projectColor: "mint",
    projectIcon: "orbit",
  });
  expect(updated.associations).toMatchObject([
    { projectColor: "mint", projectIcon: "orbit" },
    { projectColor: "mint", projectIcon: "orbit" },
  ]);

  expect((await unlink(browser("DELETE", {}), context(workspaceId, linkId))).status).toBe(200);
  expect((await snapshot()).data.devices[0]?.activity.byProject).toHaveLength(1);
  await db.task.delete({ where: { id: task.id } });
  const after = await snapshot();
  expect(after.data.devices[0]?.activity.byProject).toEqual([]);
  for (const value of ["Private summary project", "Private summary task", projectId, task.id]) {
    expect(after.raw).not.toContain(value);
  }

  const newOwner = await db.user.create({
    data: { name: "Synthetic workspace owner", email: "former-herdr-owner@example.com" },
  });
  await db.workspace.update({ where: { id: workspaceId }, data: { ownerId: newOwner.id } });
  const denied = await monitor(browser("GET"), context());
  expect(denied.status).toBe(404);
  expect(await denied.text()).not.toContain(agent.agentSessionId);

  await db.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId, userId } } });
  expect((await monitor(browser("GET"), context())).status).toBe(404);
});

it("uses a bare UUID as an exact scoped ID even when another label contains it", async () => {
  const own = await project();
  await project(workspaceId, `Copy of ${own.id}`);
  const query = new URLSearchParams({ type: "project", search: own.id });
  const response = await targets(browser("GET", undefined, cookie, `/targets?${query}`), context());
  expect((await response.json()).data.items).toEqual([
    {
      target: { type: "project", projectId: own.id },
      label: own.name,
      projectColor: null,
      projectIcon: null,
    },
  ]);
});

it("excludes receipts from activity and notifications when their baseline is missing", async () => {
  const { id, credential } = await device();
  const base = herdrBaseline([randomUUID()]);
  await submit(credential, base);
  await submit(credential, herdrSignal(base, 1));
  await submit(
    credential,
    herdrObservation(base, base.observations[0]!, 2, "blocked", new Date().toISOString()),
  );
  expect((await snapshot()).data.devices[0]?.attention).toHaveLength(1);
  await db.herdrSubmission.delete({
    where: { deviceId_submissionId: { deviceId: id, submissionId: base.submissionId } },
  });
  expect((await snapshot()).data.devices[0]).toMatchObject({
    freshness: "online",
    coverage: "awaitingBaseline",
    activity: { byAgentType: [], byProject: [] },
    attention: [],
  });
});

it("bounds device monitoring and checks current Personal workspace access for filtered reads", async () => {
  const { id, credential } = await device();
  const newer = await device();
  await db.herdrDevice.update({ where: { id }, data: { createdAt: new Date(0) } });
  const baseline = herdrBaseline();
  await submit(credential, baseline);
  await submit(credential, herdrSignal(baseline, 1));
  const agent = {
    deviceId: id,
    streamId: baseline.streamId,
    agentSessionId: baseline.observations[0]!.agentSessionId,
  };
  const target = { type: "project", projectId: (await project()).id };
  expect((await link(browser("POST", { agent, target }), context())).status).toBe(201);
  const projects = await db.project.createManyAndReturn({
    data: Array.from({ length: 75 }, (_, index) => ({
      workspaceId,
      name: `Synthetic project ${index}`,
      creationKey: randomUUID(),
    })),
    select: { id: true },
  });
  await db.herdrAssociation.createMany({
    data: projects.map(({ id: projectId }) => ({ workspaceId, userId, ...agent, projectId })),
  });
  const pageQuery = HerdrMonitoringQuery.parse({ deviceLimit: "1" });
  const principal = { authMethod: "session", userId, sessionId: randomUUID() } as const;
  const pageData = await getHerdrMonitoring(principal, workspaceId, pageQuery);
  expect(pageData.devices.map((item) => item.id)).toEqual([newer.id]);
  expect(pageData.devicesTruncated).toBe(true);
  expect(pageData.associations).toEqual([]);
  expect(pageData.associationsTruncated).toBe(false);
  const fullPageData = await getHerdrMonitoring(principal, workspaceId);
  expect(fullPageData.associations).toHaveLength(76);
  const limited = await monitor(browser("GET", undefined, cookie, "?deviceLimit=1"), context());
  expect(limited.status).toBe(200);
  expect((await limited.json()).data).toEqual({
    checkedAt: expect.any(String),
    devices: [
      {
        id: newer.id,
        freshness: "offline",
        coverage: "awaitingBaseline",
        lastHeartbeatAt: null,
        streamId: null,
      },
    ],
    devicesTruncated: true,
  });
  const filter = `?deviceId=${id}`;
  const read = (session = cookie) => monitor(browser("GET", undefined, session, filter), context());
  const own = await read();
  expect(own.status).toBe(200);
  const data = (await own.json()).data as HerdrMonitoring;
  expect(data.devices.map((item) => item.id)).toEqual([id]);
  expect(data.associationsTruncated).toBe(true);
  expect(data.associations).toHaveLength(50);
  expect(data.associations.every((item) => item.agent.deviceId === id)).toBe(true);
  expect(data.devices[0]!.activity.byProject.map(({ projectId }) => projectId).sort()).toEqual(
    data.associations.map(({ target }) => target.projectId).sort(),
  );
  const stranger = await createSignedInUser(db, "other-monitor@example.com");
  const foreign = await read(stranger.cookie);
  expect(foreign.status).toBe(404);
  expect(await foreign.text()).not.toContain(agent.agentSessionId);
  expect(await db.herdrAssociation.count({ where: { workspaceId } })).toBe(76);
  expect(await db.herdrSubmission.count({ where: { workspaceId } })).toBe(2);
  const replacement = await db.user.create({
    data: { name: "Synthetic replacement owner", email: "replacement-monitor@example.com" },
  });
  await db.workspace.update({ where: { id: workspaceId }, data: { ownerId: replacement.id } });
  expect((await read()).status).toBe(404);
  await db.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId, userId } } });
  const former = await read();
  expect(former.status).toBe(404);
  expect(
    (await monitor(browser("GET", undefined, cookie, "?deviceLimit=1"), context())).status,
  ).toBe(404);
  expect(await former.text()).not.toContain(target.projectId);
});

it("keeps herdr-core readings, links and exports private across devices and streams", async () => {
  const core = await device();
  const legacy = await device();
  const agentSessionId = randomUUID();
  const base = herdrBaseline([agentSessionId]);
  const source = base.observations[0]!;
  source.provider = "herdr-core";
  // Identical IDs on another device must not affect this stream.
  await submit(legacy.credential, { ...base, observations: [{ ...source, provider: "herdr" }] });
  await submit(core.credential, base);
  await submit(core.credential, herdrSignal(base, 1));
  const blocked = herdrObservationBatch(base, [source], 2, "blocked");
  await submit(core.credential, blocked);
  const agent = { deviceId: core.id, streamId: base.streamId, agentSessionId };
  const { id: projectId } = await project();
  const { id: taskId } = await db.task.create({
    data: {
      workspaceId,
      projectId,
      title: "Synthetic task",
      type: "FEATURE",
      creationKey: randomUUID(),
    },
  });
  const requestKey = randomUUID();
  await db.projectTimerRequest.create({
    data: { workspaceId, projectId, requestKey, inputRevision: 0, action: "start" },
  });
  const { id: workSessionId } = await db.completedTimerSession.create({
    data: { workspaceId, projectId, startRequestKey: requestKey, stoppedAt: new Date() },
  });
  const write = (target: HerdrLinkInput["target"]) =>
    link(browser("POST", { agent, target }), context());
  expect((await write({ type: "project", projectId })).status).toBe(201);
  expect((await write({ type: "task", projectId, taskId })).status).toBe(201);
  expect((await write({ type: "workSession", projectId, workSessionId })).status).toBe(201);
  const live = (await snapshot()).data;
  expect(live.devices.find((d) => d.id === legacy.id)?.readings).toMatchObject([
    { provider: "herdr", status: "working" },
  ]);
  expect(live.devices.find((d) => d.id === core.id)).toMatchObject({
    coverage: "current",
    readings: [{ provider: "herdr-core", agentSessionId, status: "blocked" }],
    attention: [{ agentSessionId }],
    activity: {
      byProject: [{ projectId, byAgentType: [{ observations: 2, attentionEvents: 1 }] }],
    },
  });
  expect(live.associations.map((item) => item.agent)).toEqual([agent, agent, agent]);

  const outsider = await createSignedInUser(db, "other-core@example.com");
  const foreign = await db.workspace.findFirstOrThrow({ where: { ownerId: outsider.userId } });
  expect((await monitor(browser("GET", undefined, outsider.cookie), context())).status).toBe(404);
  expect((await write({ type: "project", projectId: (await project(foreign.id)).id })).status).toBe(
    404,
  );
  const team = await createTeamWorkspace(db, userId);
  expect((await monitor(browser("GET"), context(team))).status).toBe(404);

  await submit(core.credential, herdrSignal(base, 3, "gap"));
  const current = async () => (await snapshot()).data.devices.find((d) => d.id === core.id)!;
  expect(await current()).toMatchObject({ coverage: "stale", attention: [] });
  const replacement = herdrBaseline([agentSessionId], new Date().toISOString());
  await submit(core.credential, replacement);
  await submit(core.credential, herdrSignal(replacement, 1));
  const renewed = await current();
  expect(renewed.readings).toMatchObject([{ provider: "herdr", agentSessionId }]);
  expect(
    renewed.history.filter((row) => row.kind === "observation").map((row) => row.provider),
  ).toEqual(["herdr", "herdr-core", "herdr-core"]);
  expect(renewed.activity.byAgentType).toMatchObject([{ sessions: 2, observations: 3 }]);
  expect(renewed.activity.byProject[0]?.byAgentType).toMatchObject([
    { sessions: 1, observations: 2 },
  ]);

  const personal = await exportFiles(await accountExport(browser("GET")));
  const workspace = await exportFiles(await workspaceExport(browser("GET"), context()));
  expect(JSON.parse(personal["herdrDevices.json"]!)).toContainEqual(
    expect.objectContaining({ id: core.id }),
  );
  expect(JSON.parse(workspace["herdrAssociations.json"]!)).toMatchObject(
    Array.from({ length: 3 }, () => ({ ...agent, projectId, agentType: "codex" })),
  );
  for (const files of [personal, workspace]) {
    expect(Object.values(files).join("")).not.toContain(source.observationId);
  }
  expect(
    (
      await revoke(browser("DELETE", {}), {
        params: Promise.resolve({ id: workspaceId, deviceId: core.id }),
      })
    ).status,
  ).toBe(200);
  await submit(core.credential, base, 401);
  expect(await current()).toMatchObject({ freshness: "revoked" });
});

it(
  "takes herdr-core readings from the enrolled CLI through intake to monitoring",
  { timeout: 30_000 },
  async () => {
    const enrolled = await device();
    const t = { after: onTestFinished };
    const core = await fakeHerdrCore(t);
    core.terminals = [agent("t1b", "working", "codex", process.pid)];
    const replies: number[] = [];
    const server = await syntheticHttps(t, core.runtime, async (req, res) => {
      expect(req.url).toBe("/api/v1/herdr/intake");
      let body = "";
      for await (const chunk of req) body += chunk;
      const response = await intake(
        new Request(BASE_URL + req.url, {
          method: req.method,
          headers: {
            authorization: req.headers.authorization ?? "",
            "content-type": "application/json",
            "herdr-baseline-bound": req.headers["herdr-baseline-bound"] as string,
          },
          body,
        }),
      );
      replies.push(response.status);
      res.writeHead(response.status).end();
    });
    const run = startCoreCli(t, core.runtime, server, enrolled);
    const waitFor = async (count: number) => {
      await vi.waitFor(() => expect(replies).toHaveLength(count), { timeout: 6000 });
      expect(replies.every((code) => code === 204)).toBe(true);
      const { raw, data } = await snapshot();
      expect(raw).not.toContain(PLANTED);
      expect(data.devices[0]).toMatchObject({
        id: enrolled.id,
        coverage: "current",
        freshness: "online",
      });
      return data.devices[0]!.readings;
    };
    const working = await waitFor(2);
    expect(working).toMatchObject([
      { provider: "herdr-core", agentType: "codex", status: "working" },
    ]);
    core.terminals = [agent("t1b", "blocked", "codex", process.pid)];
    core.event("status");
    expect(await waitFor(3)).toMatchObject([
      { agentSessionId: working[0]!.agentSessionId, status: "blocked" },
    ]);
    // A kill in a second shell leaves the root status in the list.
    const report = agent("t1b", "blocked", "codex", process.pid);
    const pid = run.child.pid!;
    core.terminals = [{ ...report, foreground: { pid, name: "bash", argv: ["bash"] } }];
    core.event("foreground");
    expect(await waitFor(5)).toEqual([]);
    // An editor takes the foreground. Force a new baseline of the unchanged report.
    core.terminals = [agent("t1b", "blocked", "codex", pid)];
    core.notify({ method: "missed" });
    expect(await waitFor(7)).toEqual([]);
    core.terminals = [{ ...agent("t1b", "working", "codex", pid), status_ms: Date.now() }];
    core.event("status");
    const replacement = await waitFor(9);
    expect(replacement).toMatchObject([{ agentType: "codex", status: "working" }]);
    expect(replacement[0]!.agentSessionId).not.toBe(working[0]!.agentSessionId);
    core.terminals = [];
    core.event("exit");
    expect(await waitFor(11)).toEqual([]);
    run.child.kill("SIGINT");
    expect(await run.ended).toBe(0);
    expect(run.stderr).toBe("");
  },
);

it("checks extra fields separately on the reading, agent and target", async () => {
  const { id: deviceId, credential } = await device();
  const baseline = herdrBaseline();
  await submit(credential, baseline);
  await submit(credential, herdrSignal(baseline, 1));
  const agent = {
    deviceId,
    streamId: baseline.streamId,
    agentSessionId: baseline.observations[0]!.agentSessionId,
  };
  const target = { type: "project", projectId: (await project()).id };
  expect((await link(browser("POST", { agent, target }), context())).status).toBe(201);
  const { data } = await snapshot();
  const valid = HerdrMonitoringDetailResponse.parse({ data });
  expect(HerdrMonitoringDetailReader.parse(valid)).toEqual(valid);
  const legacy = structuredClone(valid);
  const activity = legacy.data.devices[0]!.activity;
  for (const total of [...activity.byAgentType, ...activity.byProject[0]!.byAgentType]) {
    expect(total.finishedTurns).toBe(0);
    Reflect.deleteProperty(total, "finishedTurns");
  }
  expect(HerdrMonitoringDetailResponse.safeParse(legacy).success).toBe(false);
  expect(HerdrMonitoringDetailReader.parse(legacy)).toEqual(legacy);
  for (const path of ["reading", "agent", "target"] as const) {
    const reply = structuredClone(valid);
    const field =
      path === "reading" ? reply.data.devices[0]!.readings[0]! : reply.data.associations[0]![path];
    Object.assign(field, { unexpected: true });
    expect(HerdrMonitoringDetailResponse.safeParse(reply).success).toBe(false);
    expect(HerdrMonitoringDetailReader.parse(reply)).toEqual(valid);
  }
});

function durableBaseline(ids: string[], at: number, gapBeforeBaseline = false) {
  const base = herdrBaseline(ids, new Date(at).toISOString());
  base.durableSessions = true;
  base.gapBeforeBaseline = gapBeforeBaseline;
  for (const [index, reading] of base.observations.entries()) {
    reading.provider = "herdr-core";
    reading.slotId = index.toString(16).padStart(64, "0");
  }
  return base;
}

it("reads only the linked stream and its profile when a legacy agent reuses a durable ID", async () => {
  const { id: deviceId, credential } = await device();
  const selected = await project();
  const same = await project();
  const other = await project(workspaceId, "Hidden project");
  const agentSessionId = randomUUID();
  const t = Date.now() - 8000;
  const base = durableBaseline([agentSessionId], t);
  await submit(credential, base);
  const next = durableBaseline([agentSessionId], t + 1000);
  await submit(credential, next);
  const profile = await db.herdrAgentProfile.create({
    data: { workspaceId, userId, name: "Assigned", role: "WORKER" },
  });
  await db.herdrAgentSession.updateMany({ where: { deviceId }, data: { profileId: profile.id } });
  const source = { workspaceId, userId, deviceId, agentSessionId, streamId: base.streamId };
  await db.herdrAssociation.createMany({
    data: [selected, same, other].map(({ id: projectId }) => ({ ...source, projectId })),
  });
  const data = await projectMonitor(selected.id);
  const { id, name, role } = profile;
  const reading = {
    agentSessionId,
    firstStreamId: base.streamId,
    assignmentRevision: expect.any(Number),
    releasedAt: null,
    profile: { id, name, role },
  };
  expect(data.devices).toMatchObject([
    { id: deviceId, streamId: next.streamId, readings: [reading] },
  ]);
  expect(data.associations).toMatchObject([
    {
      firstStreamId: base.streamId,
      agent: { streamId: next.streamId },
      target: { projectId: selected.id },
    },
  ]);
  const result = JSON.stringify(data);
  for (const hidden of [same.id, other.id, other.name]) expect(result).not.toContain(hidden);
  expect(result).not.toMatch(/"(suggestion|activity|history|attention)"/);
  expect((await snapshot()).data.associations).toHaveLength(3);
  const legacy = herdrBaseline([agentSessionId], new Date(t + 2000).toISOString());
  await submit(credential, legacy);
  expect(await projectMonitor(selected.id)).toMatchObject({ devices: [], associations: [] });
});

it("limits only devices with a reading linked to the project", async () => {
  const selected = await project();
  const other = await project();
  const { id, credential } = await device();
  const agentSessionId = randomUUID();
  const base = durableBaseline([agentSessionId], Date.now() - 3000);
  base.observations[0]!.projectId = selected.id;
  await submit(credential, base);
  await db.herdrDevice.update({ where: { id }, data: { createdAt: new Date(0) } });
  const newer = await db.herdrDevice.createManyAndReturn({
    data: Array.from({ length: 20 }, () => ({
      workspaceId,
      userId,
      credentialDigest: Buffer.alloc(32),
    })),
  });
  const extra = durableBaseline([randomUUID()], Date.now() - 1000);
  extra.observations[0]!.projectId = other.id;
  await db.$executeRaw`
    INSERT INTO "HerdrSubmission" ("workspaceId","deviceId","submissionId","streamId",
      sequence,kind,"sentAt",digest,observations,"gapBeforeBaseline","durableSessions")
    SELECT "workspaceId",id,gen_random_uuid(),${extra.streamId}::uuid,
      0,'baseline',${new Date(extra.sentAt)},${Buffer.alloc(32)},${JSON.stringify(extra.observations)}::jsonb,false,true
    FROM "HerdrDevice" WHERE "workspaceId"=${workspaceId}::uuid AND id<>${id}::uuid`;
  expect(await projectMonitor(selected.id)).toMatchObject({
    devices: [{ id }],
    devicesTruncated: false,
  });
  const exact = await projectMonitor(other.id);
  expect(exact.devicesTruncated).toBe(false);
  expect(exact.devices).toHaveLength(20);
  await db.herdrAssociation.createMany({
    data: newer.map(({ id: deviceId }) => ({
      workspaceId,
      userId,
      deviceId,
      streamId: extra.streamId,
      agentSessionId: extra.observations[0]!.agentSessionId,
      projectId: selected.id,
    })),
  });
  const full = await projectMonitor(selected.id);
  expect(full.devicesTruncated).toBe(true);
  expect(full.devices).toHaveLength(20);
  expect(JSON.stringify(full)).not.toContain(id);
});

it("keeps the original project and attention receipt across inventory changes", async () => {
  const { id: deviceId, credential } = await device();
  const a = randomUUID(),
    b = randomUUID();
  const t = Date.now() - 15000;
  const open = async (base: ReturnType<typeof durableBaseline>) => {
    await submit(credential, base);
    await submit(credential, { ...herdrSignal(base, 1), sentAt: base.sentAt });
  };
  const initial = durableBaseline([a], t);
  await open(initial);
  const target = { type: "project", projectId: (await project()).id };
  const attach = (streamId: string) =>
    link(browser("POST", { agent: { deviceId, streamId, agentSessionId: a }, target }), context());
  expect((await attach(initial.streamId)).status).toBe(201);
  const together = durableBaseline([a, b], t + 1000);
  await open(together);
  const state = () =>
    db.herdrAgentState.findFirstOrThrow({ where: { workspaceId, deviceId, agentSessionId: a } });
  expect((await state()).workingSince?.toISOString()).toBe(initial.sentAt);
  expect((await snapshot()).data.devices[0]!.history.some((row) => row.kind === "gap")).toBe(false);
  expect((await attach(together.streamId)).status).toBe(409);
  const alone = durableBaseline([a], t + 2000);
  alone.endedSessionIds = [b];
  alone.observations[0]!.status = "blocked";
  await open(alone);
  const alert = (await snapshot()).data.devices[0]!.attention;
  expect(alert).toMatchObject([{ agentSessionId: a, observedAt: alone.sentAt }]);
  expect((await state()).workingSince).toBeNull();
  const repeated = durableBaseline([a], t + 3000);
  repeated.observations[0]!.status = "blocked";
  await open(repeated);
  await submit(credential, repeated);
  expect((await snapshot()).data.devices[0]!.attention).toEqual(alert);
  await submit(credential, { ...herdrSignal(repeated, 2, "gap"), sentAt: repeated.sentAt });
  const missing = durableBaseline([], t + 4000, true);
  await open(missing);
  const restart = durableBaseline([a], t + 5000, true);
  restart.observations[0]!.status = "blocked";
  await open(restart);
  expect((await snapshot()).data.devices[0]!.attention).toEqual([]);
  const change = (seq: number, status: "idle" | "blocked") =>
    herdrObservationBatch(
      restart,
      restart.observations,
      seq,
      status,
      new Date(t + 5000 + 1000 * seq).toISOString(),
    );
  await submit(credential, change(2, "idle"));
  const blocked = change(3, "blocked");
  await submit(credential, blocked);
  await submit(credential, blocked);
  const { raw, data } = await snapshot();
  expect(raw).not.toContain("slotId");
  expect(data.associations).toMatchObject([
    { agent: { agentSessionId: a, streamId: restart.streamId } },
  ]);
  expect(data.devices[0]).toMatchObject({
    attention: [{ observedAt: blocked.sentAt }],
    activity: {
      byAgentType: [{ sessions: 2, attentionEvents: 2 }],
      byProject: [{ byAgentType: [{ sessions: 1, observations: 7, attentionEvents: 2 }] }],
    },
  });
  const replacement = durableBaseline([randomUUID()], t + 10000);
  await open(replacement);
  expect((await snapshot()).data.associations[0]!.agent.streamId).toBe(initial.streamId);
  await submit(credential, durableBaseline([a], t + 11000), 409);
  await submit(
    credential,
    durableBaseline([replacement.observations[0]!.agentSessionId, b], t + 12000),
    409,
  );
  const personal = await exportFiles(await accountExport(browser("GET")));
  const workspace = await exportFiles(await workspaceExport(browser("GET"), context()));
  const saved = JSON.parse(personal["herdrDevices.json"]!)[0];
  expect(saved).toMatchObject({ id: deviceId, storedSessions: 3 });
  expect(saved).not.toHaveProperty("agentSessions");
  expect(personal["herdrDevices.json"]).not.toContain(initial.observations[0]!.slotId!);
  expect(JSON.parse(workspace["herdrAssociations.json"]!)).toMatchObject([
    { durable: true, agentSessionId: a, streamId: initial.streamId },
  ]);
  expect(
    (
      await revoke(browser("DELETE", {}), {
        params: Promise.resolve({ id: workspaceId, deviceId }),
      })
    ).status,
  ).toBe(200);
  await submit(credential, replacement, 401);
  const next = await db.user.create({ data: { name: "New", email: "next@example.com" } });
  await db.workspace.update({ where: { id: workspaceId }, data: { ownerId: next.id } });
  const former = await exportFiles(await accountExport(browser("GET")));
  const devices = JSON.parse(former["herdrDevices.json"]!);
  expect(devices).toMatchObject([{ id: deviceId }]);
  expect(devices[0]).not.toHaveProperty("storedSessions");
  // Account authentication creates a new Personal workspace after transfer.
  const personalSetup = await db.workspace.findFirstOrThrow({
    where: { ownerId: userId, type: "PERSONAL" },
  });
  expect(personalSetup.id).not.toBe(workspaceId);
  await db.workspace.delete({ where: { id: personalSetup.id } });
  expect(await db.herdrAgentSession.count({ where: { workspaceId, deviceId } })).toBe(3);
  await db.user.delete({ where: { id: userId } });
  expect(await db.herdrAgentSession.count({ where: { workspaceId, deviceId } })).toBe(0);
});

it("isolates old links and identical durable IDs on two devices and refuses conflicting proof", async () => {
  const one = await device(),
    two = await device(),
    id = randomUUID();
  const t = Date.now() - 12000;
  const old = herdrBaseline([id], new Date(t).toISOString());
  await submit(one.credential, old);
  await submit(one.credential, { ...herdrSignal(old, 1), sentAt: old.sentAt });
  const target = { type: "project", projectId: (await project()).id };
  const agent = { deviceId: one.id, streamId: old.streamId, agentSessionId: id };
  expect((await link(browser("POST", { agent, target }), context())).status).toBe(201);
  const base = durableBaseline([id], t + 1000);
  for (const d of [one, two]) {
    await submit(d.credential, base);
    await submit(d.credential, { ...herdrSignal(base, 1), sentAt: base.sentAt });
  }
  const row = base.observations[0]!;
  const before = await db.herdrDevice.findUnique({ where: { id: one.id } });
  for (const patch of [
    { slotId: "b".repeat(64) },
    { agentType: "claude" },
    { provider: "herdr" },
  ]) {
    const wrong = durableBaseline([id], t + 2000);
    Object.assign(wrong.observations[0]!, patch);
    await submit(one.credential, wrong, 409);
    await submit(
      one.credential,
      herdrObservationBatch(base, [{ ...row, ...patch } as typeof row], 2, "done"),
      409,
    );
  }
  await submit(
    one.credential,
    herdrObservationBatch(base, [{ ...row, slotId: undefined }], 2, "idle"),
    409,
  );
  await submit(one.credential, durableBaseline([id, id], t + 3000), 409);
  const unknownExit = durableBaseline([], t + 3000);
  unknownExit.endedSessionIds = [randomUUID()];
  await submit(one.credential, unknownExit, 409);
  const duplicateSlot = durableBaseline([id, randomUUID()], t + 4000);
  duplicateSlot.observations[1]!.slotId = row.slotId;
  await submit(one.credential, duplicateSlot, 409);
  expect(await db.herdrDevice.findUnique({ where: { id: one.id } })).toEqual(before);
  const data = (await snapshot()).data;
  expect(data.associations).toMatchObject([{ agent }]);
  expect(data.devices.find((d) => d.id === one.id)?.activity).toMatchObject({
    byAgentType: [{ sessions: 2 }],
    byProject: [{ byAgentType: [{ observations: 1 }] }],
  });
  expect(data.devices.find((d) => d.id === two.id)?.activity).toMatchObject({
    byAgentType: [{ sessions: 1 }],
    byProject: [],
  });
  await db.workspace.delete({ where: { id: workspaceId } });
  expect(await db.herdrAgentSession.count({ where: { workspaceId } })).toBe(0);
});

it("serializes competing replacements and a link against a submission", async () => {
  const { id: deviceId, credential } = await device();
  const a = randomUUID(),
    t = Date.now() - 5000;
  const base = durableBaseline([a], t);
  await submit(credential, base);
  await submit(credential, herdrSignal(base, 1));
  const target = { type: "project", projectId: (await project()).id };
  const agent = { deviceId, streamId: base.streamId, agentSessionId: a };
  const [created] = await Promise.all([
    link(browser("POST", { agent, target }), context()),
    submit(credential, herdrObservationBatch(base, base.observations, 2, "idle")),
  ]);
  expect(created.status).toBe(201);
  const next = Date.now();
  const send = (input: unknown) =>
    intake(
      new Request(BASE_URL + "/api/v1/herdr/intake", {
        method: "POST",
        headers: { authorization: "Bearer " + credential, "content-type": "application/json" },
        body: JSON.stringify(input),
      }),
    );
  const replies = await Promise.all([
    send(durableBaseline([randomUUID()], next)),
    send(durableBaseline([randomUUID()], next)),
  ]);
  expect(replies.map((r) => r.status).sort()).toEqual([204, 409]);
  expect(await db.herdrAgentSession.count({ where: { workspaceId, deviceId } })).toBe(2);
  expect(await db.herdrAgentSession.count({ where: { workspaceId, deviceId, ended: false } })).toBe(
    1,
  );
  expect((await snapshot()).data.associations).toMatchObject([{ agent }]);
});

it("bounds open and stored sessions without blocking a known session at capacity", async () => {
  const { id: deviceId, credential } = await device();
  const t = Date.now() - 10000;
  const full = durableBaseline(
    Array.from({ length: 256 }, () => randomUUID()),
    t,
  );
  await submit(credential, full);
  await submit(
    credential,
    durableBaseline(
      Array.from({ length: 257 }, () => randomUUID()),
      t + 100,
    ),
    400,
  );
  const extra = durableBaseline([randomUUID()], t + 1000, true);
  extra.observations[0]!.slotId = "f".repeat(64);
  await submit(credential, extra, 409);
  extra.endedSessionIds = [full.observations[0]!.agentSessionId];
  await submit(credential, extra);
  // Fill the archived part directly. Exercise the boundary through intake.
  await db.$executeRaw`INSERT INTO "HerdrAgentSession" ("workspaceId","deviceId","agentSessionId","slotId",provider,"agentType","firstStreamId",ended,"firstAcceptedAt","firstBaselineAt")
      SELECT ${workspaceId}::uuid,${deviceId}::uuid,gen_random_uuid(),repeat('0',64),'herdr-core','codex',gen_random_uuid(),true,now(),now() FROM generate_series(1,65536-257)`;
  await db.$executeRaw`UPDATE "HerdrDevice" SET "storedSessions"=65536 WHERE "workspaceId"=${workspaceId}::uuid AND id=${deviceId}::uuid`;
  // Replace an occupied slot so only the stored count would increase.
  const replacement = durableBaseline([randomUUID()], t + 2000);
  replacement.observations[0]!.slotId = full.observations[1]!.slotId;
  await submit(credential, replacement, 409);
  const files = await exportFiles(await accountExport(browser("GET")));
  expect(JSON.parse(files["herdrDevices.json"]!)).toMatchObject([
    { id: deviceId, storedSessions: 65536 },
  ]);
  expect(files["herdrDevices.json"]).not.toContain("agentSessions");
  const resume = durableBaseline([extra.observations[0]!.agentSessionId], t + 3000);
  resume.observations[0]!.slotId = extra.observations[0]!.slotId;
  await submit(credential, resume);
  expect(await db.herdrAgentSession.count({ where: { workspaceId, deviceId } })).toBe(65536);
});

it("shows finished turns by agent type and project, including zero", async () => {
  const { id: deviceId, credential } = await device();
  const t = Date.now() - 10000;
  const base = durableBaseline([randomUUID(), randomUUID()], t);
  const [a, b] = base.observations;
  b!.status = "working";
  await submit(credential, base);
  await submit(credential, { ...herdrSignal(base, 1), sentAt: base.sentAt });
  const agent = { deviceId, streamId: base.streamId, agentSessionId: a!.agentSessionId };
  const target = { type: "project", projectId: (await project()).id };
  expect((await link(browser("POST", { agent, target }), context())).status).toBe(201);
  const page = async () => {
    const { data } = await snapshot();
    return renderToStaticMarkup(
      createElement(HerdrObservations, { data, deviceFilter: {}, names: new Map() }),
    );
  };
  expect((await page()).match(/0 finished turns/g)).toHaveLength(2);
  const next = durableBaseline([a!.agentSessionId, b!.agentSessionId], t + 1000);
  for (const reading of next.observations) reading.status = "done";
  await submit(credential, next);
  await submit(credential, next);
  const html = await page();
  expect(html).toContain("2 finished turns");
  expect(html).toContain("1 finished turn<");
  expect(html).toContain("Working to Done");
  expect(html).toContain("background");
});

it("explains stream counts on a device without durable sessions", async () => {
  const { credential } = await device();
  const base = herdrBaseline();
  await submit(credential, base);
  await submit(credential, herdrSignal(base, 1));
  const principal = { authMethod: "session", userId, sessionId: randomUUID() } as const;
  const { data } = await getHerdrMonitoringPageData(principal, workspaceId, {});
  const html = renderToStaticMarkup(
    createElement(HerdrObservations, { data, names: new Map(), deviceFilter: {} }),
  );
  expect(html).toContain("The current connector counts a run again when a new stream starts.");
});

it("pages through 51 carried alerts in both directions and reports a lost boundary only on the page", async () => {
  const { id: deviceId, credential } = await device();
  const ids = Array.from({ length: 51 }, () => randomUUID());
  const start = Date.now() - 40000;
  const open = async (offset: number, blocked: boolean, gap = false) => {
    const base = durableBaseline(ids, start + offset * 1000, gap);
    for (const r of base.observations) r.status = blocked ? "blocked" : "working";
    await submit(credential, base);
    await submit(credential, { ...herdrSignal(base, 1), sentAt: base.sentAt });
    return base;
  };
  const unrelated = await open(0, false);
  await open(1, true);
  const principal = { authMethod: "session", userId, sessionId: randomUUID() } as const;
  async function page(cursor?: string | null, newer = false, restart = false) {
    const query = HerdrMonitoringQuery.parse(
      cursor ? { [newer ? "newerAlerts" : "olderAlerts"]: cursor } : {},
    );
    const result = await getHerdrMonitoringPageData(principal, workspaceId, query);
    expect(result.restartedAlerts).toBe(restart ? deviceId : undefined);
    HerdrMonitoringDetailResponse.parse({ data: result.data });
    const html = renderToStaticMarkup(
      createElement(HerdrObservations, {
        data: result.data,
        deviceFilter: {},
        names: new Map(),
        restartedAlerts: result.restartedAlerts,
      }),
    );
    expect(html.includes("The alert list starts again at the newest alerts.")).toBe(restart);
    expect(html).not.toContain(
      "The current connector counts a run again when a new stream starts.",
    );
    return result.data.devices[0]!;
  }
  const first = await page();
  const secondStream = await open(2, true);
  const second = await page(first.olderAlertCursor);
  expect(second.olderAlertCursor?.split("~")[1]).toBe(secondStream.streamId);
  await open(3, true);
  const last = await page(second.olderAlertCursor);
  expect(last.olderAlertCursor).toBeNull();
  expect(
    [...first.attention, ...second.attention, ...last.attention].map((a) => a.agentSessionId),
  ).toEqual([...ids].reverse());
  await open(4, true);
  const back = await page(last.newerAlertCursor, true);
  expect(back.attention).toEqual(second.attention);
  const fifth = await open(5, true);
  expect((await page(back.newerAlertCursor, true)).attention).toEqual(first.attention);
  for (const stream of [unrelated.streamId, randomUUID()]) {
    const key = first.olderAlertCursor!.split("~");
    key[1] = stream;
    expect((await page(key.join("~"), false, true)).attention).toEqual(first.attention);
  }
  for (const [field, value] of [
    [2, new Date(start + 1500).toISOString()],
    [3, "2"],
    [4, "31"],
    [5, ids[0]!],
  ] as const) {
    const key = first.olderAlertCursor!.split("~");
    key[field] = value;
    expect((await page(key.join("~"), false, true)).attention).toEqual(first.attention);
  }
  await submit(
    credential,
    herdrObservationBatch(
      fifth,
      [fifth.observations.at(-1)!],
      2,
      "idle",
      new Date(start + 5500).toISOString(),
    ),
  );
  expect((await page(second.newerAlertCursor, true)).attention).toEqual(first.attention.slice(1));
  const pending = durableBaseline(ids, start + 6000);
  for (const r of pending.observations) r.status = "blocked";
  await submit(credential, pending);
  expect((await page(first.olderAlertCursor)).attention).toEqual([]);
  await submit(credential, { ...herdrSignal(pending, 1), sentAt: pending.sentAt });
  expect((await page(first.olderAlertCursor)).attention).toEqual(second.attention);
  await open(7, true, true);
  expect((await page(first.olderAlertCursor)).attention).toEqual([]);
});

it.each([51, 91])(
  "returns adjacent live rows when an older page empties among %i alerts",
  async (count) => {
    const { credential } = await device();
    const ids = Array.from({ length: count }, () => randomUUID());
    const start = Date.now() - 10000;
    const base = durableBaseline(ids, start);
    for (const r of base.observations) r.status = "working";
    await submit(credential, base);
    await submit(credential, { ...herdrSignal(base, 1), sentAt: base.sentAt });
    const change = async (seq: number, from: number, to: number, status: "idle" | "blocked") =>
      submit(
        credential,
        herdrObservationBatch(
          base,
          base.observations.slice(from, to),
          seq,
          status,
          new Date(start + seq * 1000).toISOString(),
        ),
      );
    await change(2, 0, count, "blocked");
    const principal = { authMethod: "session", userId, sessionId: randomUUID() } as const;
    const page = async (cursor?: string | null, newer = false, restart = false) => {
      const query = HerdrMonitoringQuery.parse(
        cursor ? { [newer ? "newerAlerts" : "olderAlerts"]: cursor } : {},
      );
      const result = await getHerdrMonitoringPageData(principal, workspaceId, query);
      HerdrMonitoringDetailResponse.parse({ data: result.data });
      const device = result.data.devices[0]!;
      expect(result.restartedAlerts).toBe(restart ? device.id : undefined);
      return device;
    };
    let before = await page();
    for (let remaining = count - 20; remaining > 31; remaining -= 20)
      before = await page(before.olderAlertCursor);
    expect(before.attention.at(-1)?.agentSessionId).toBe(ids[31]);
    const border = await page(before.olderAlertCursor);
    expect(border.attention.at(-1)?.agentSessionId).toBe(ids[11]);
    if (count === 91) {
      // Clear all newer rows while a full page and an older page remain.
      await change(3, 31, count, "idle");
      const newest = await page(border.newerAlertCursor, true, true);
      expect(newest.attention).toEqual(border.attention);
      expect((await page(newest.olderAlertCursor)).attention).toHaveLength(11);
      await change(4, 31, count, "blocked");
      before = await page(border.newerAlertCursor, true);
    }
    const sequence = count === 91 ? 5 : 3;
    await change(sequence, 0, 11, "idle");
    const returned = await page(border.olderAlertCursor);
    expect(returned.attention).toEqual(border.attention);
    expect(returned.olderAlertCursor).toBeNull();
    expect((await page(returned.newerAlertCursor, true)).attention).toEqual(before.attention);
    await change(sequence + 1, 31, count, "idle");
    expect((await page(border.newerAlertCursor, true, true)).attention).toEqual(border.attention);
  },
);

it("uses the published schema and a private keyring login for a durable CLI run", async () => {
  const enrolled = await device();
  const t = { after: onTestFinished };
  const core = await fakeHerdrCore(t);
  core.terminals = [agent("t2", "working", "claude-code", process.pid)];
  const paths: string[] = [];
  const server = await syntheticHttps(t, core.runtime, async (req, res) => {
    paths.push(req.url!);
    if (req.method === "GET") {
      expect(req.headers.authorization).toBeUndefined();
      const response = await schema(new Request(BASE_URL + req.url));
      res.writeHead(response.status).end(await response.text());
      return;
    }
    let body = "";
    for await (const chunk of req) body += chunk;
    expect(body).not.toContain(PLANTED);
    expect(req.headers.authorization).toBe("Bearer " + enrolled.credential);
    const response = await intake(
      new Request(BASE_URL + req.url, {
        method: "POST",
        headers: {
          authorization: req.headers.authorization!,
          "content-type": "application/json",
          "herdr-baseline-bound": req.headers["herdr-baseline-bound"] as string,
        },
        body,
      }),
    );
    res.writeHead(response.status).end();
  });
  const { approveTrial } = await vi.importActual<{
    approveTrial: (directory: string, server: string, id: string, token: string) => string;
  }>("../../../cli/src/fixtures/herdr-trial");
  const credential = approveTrial(
    join(core.runtime, "state"),
    server.origin,
    enrolled.id,
    enrolled.credential,
  );
  const run = startCoreCli(t, core.runtime, server, { ...enrolled, credential });
  await vi.waitFor(() => expect(core.count("terminal.list")).toBeGreaterThanOrEqual(2), {
    timeout: 8000,
  });
  expect(paths).toEqual(["/api/v1/openapi.json", "/api/v1/herdr/intake", "/api/v1/herdr/intake"]);
  expect(await db.herdrAgentSession.count({ where: { deviceId: enrolled.id } })).toBe(1);
  run.child.kill("SIGINT");
  expect(await run.ended).toBe(0);
  expect(run.stderr + run.stdout).not.toContain(PLANTED);
});

it("accepts mixed proposals privately and never reconsiders an existing session", async () => {
  const { id: deviceId, credential } = await device();
  const outsider = await createSignedInUser(db, "other-links@example.com");
  const foreign = await db.workspace.findFirstOrThrow({ where: { ownerId: outsider.userId } });
  const team = await createTeamWorkspace(db, userId, [{ userId: outsider.userId, role: "MEMBER" }]);
  const { id: open } = await project();
  const { id: archived } = await project(workspaceId, "Closed project");
  await db.project.update({ where: { id: archived }, data: { archivedAt: new Date() } });
  const hidden = [
    (await project(foreign.id, "private foreign")).id,
    (await project(team, "private team")).id,
    archived,
    randomUUID(),
  ];
  const ids = Array.from({ length: 6 }, () => randomUUID());
  const t = Date.now() - 6000;
  const base = durableBaseline(ids, t);
  const marker = "planted-local-text";
  const log = vi.spyOn(process.stdout, "write");
  try {
    for (const key of ["projectId", "path", "folder", "tab", "rule", "title"]) {
      const bad = structuredClone(base);
      Object.assign(bad.observations[0]!, { [key]: marker });
      const response = await intake(
        new Request(BASE_URL, {
          method: "POST",
          headers: { authorization: "Bearer " + credential, "content-type": "application/json" },
          body: JSON.stringify(bad),
        }),
      );
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain(marker);
    }
    [open, ...hidden].forEach((projectId, i) => {
      base.observations[i]!.projectId = projectId;
    });
    await submit(credential, base);
    await submit(credential, base);
    const changed = structuredClone(base);
    changed.observations[0]!.projectId = randomUUID();
    await submit(credential, changed, 409);
    const where = { workspaceId, deviceId };
    const links = await db.herdrAssociation.findMany({ where });
    expect(links).toMatchObject([{ automatic: true, projectId: open, agentSessionId: ids[0] }]);
    const saved = JSON.stringify([
      await db.herdrSubmission.findMany({ where }),
      await db.herdrAgentState.findMany({ where }),
      await db.herdrAgentSession.findMany({ where }),
    ]);
    expect(saved).not.toContain("projectId");
    const { raw, data } = await snapshot();
    expect(data.associations[0]).not.toHaveProperty("origin");
    const files = await exportFiles(await workspaceExport(browser("GET"), context()));
    expect(JSON.parse(files["herdrAssociations.json"]!)).toMatchObject([
      { origin: "automatic", durable: true, projectId: open },
    ]);
    for (const privateValue of [...hidden, marker, "private foreign", "private team"]) {
      expect(raw + saved + JSON.stringify(links) + JSON.stringify(log.mock.calls)).not.toContain(
        privateValue,
      );
    }
    const remove = (session: string) =>
      unlink(browser("DELETE", {}, session), context(workspaceId, links[0]!.id));
    const input = {
      agent: { deviceId, streamId: base.streamId, agentSessionId: ids[0] },
      target: { type: "project", projectId: open },
    };
    for (const status of [403, 404]) {
      const denied = await monitor(
        browser("GET", undefined, outsider.cookie, "?profiles=true"),
        context(team),
      );
      expect(denied.status).toBe(status);
      expect(await denied.text()).not.toContain("Synthetic project");
      expect((await link(browser("POST", input, outsider.cookie), context(team))).status).toBe(
        status,
      );
      expect(
        (await unlink(browser("DELETE", {}, outsider.cookie), context(team, links[0]!.id))).status,
      ).toBe(status);
      if (status === 403)
        await db.workspaceMember.delete({
          where: { workspaceId_userId: { workspaceId: team, userId: outsider.userId } },
        });
    }
    expect((await remove(outsider.cookie)).status).toBe(404);
    expect((await remove(cookie)).status).toBe(200);
    await submit(credential, base);
    await db.project.update({ where: { id: archived }, data: { archivedAt: null } });
    const restarted = durableBaseline(ids, t + 1000, true);
    for (const row of restarted.observations) row.projectId = open;
    await submit(credential, restarted);
    await submit(credential, restarted);
    expect(await db.herdrAssociation.count({ where })).toBe(0);
  } finally {
    log.mockRestore();
  }
});

it.each(["project", "task", "workSession"] as const)(
  "replaces the automatic link with a manual %s on a stored run",
  async (type) => {
    const { id: deviceId, credential } = await device();
    const agentSessionId = randomUUID();
    const t = Date.now() - 8000;
    const base = durableBaseline([agentSessionId], t);
    const { id: projectId } = await project();
    base.observations[0]!.projectId = projectId;
    await submit(credential, base);
    const next = durableBaseline([agentSessionId], t + 1000);
    next.observations[0]!.projectId = (await project(workspaceId, "Ignored proposal")).id;
    await submit(credential, next);
    const where = { workspaceId, deviceId };
    const automatic = await db.herdrAssociation.findFirstOrThrow({ where });
    expect(automatic).toMatchObject({ automatic: true, projectId });
    const details = async () => {
      const response = await monitor(
        browser("GET", undefined, cookie, "?profiles=true&deviceId=" + deviceId),
        context(),
      );
      expect(response.status).toBe(200);
      const result = await response.json();
      const { data } = HerdrMonitoringDetailResponse.parse(result);
      const legacy = HerdrMonitoringDetailReader.parse(result).data.associations;
      expect(legacy).toHaveLength(data.associations.length);
      for (const link of legacy) {
        expect(link).not.toHaveProperty("origin");
        expect(link).not.toHaveProperty("firstStreamId");
      }
      return data;
    };
    const page = await details();
    expect(page.associations).toMatchObject([
      { firstStreamId: base.streamId, origin: "automatic", agent: { streamId: next.streamId } },
    ]);
    const html = renderToStaticMarkup(
      createElement(HerdrObservations, { data: page, names: new Map(), deviceFilter: {} }),
    );
    expect(html.match(/Automatic link to Synthetic project/g)).toHaveLength(3);
    const replacement = durableBaseline([randomUUID()], t + 2000);
    if (type !== "project") await submit(credential, replacement);
    const agent = {
      deviceId,
      agentSessionId,
      streamId: type === "project" ? next.streamId : base.streamId,
    };
    const target: HerdrLinkInput["target"] = { type: "project", projectId };
    let choice: HerdrLinkInput["target"] = target;
    if (type === "task") {
      const task = await db.task.create({
        data: {
          workspaceId,
          projectId,
          title: "Manual task",
          type: "BUG",
          creationKey: randomUUID(),
        },
      });
      choice = { type, projectId, taskId: task.id };
    }
    if (type === "workSession") {
      const startRequestKey = randomUUID();
      await db.projectTimerRequest.create({
        data: {
          workspaceId,
          projectId,
          requestKey: startRequestKey,
          inputRevision: 0,
          action: "start",
        },
      });
      const session = await db.completedTimerSession.create({
        data: { workspaceId, projectId, startRequestKey, stoppedAt: new Date() },
      });
      choice = { type, projectId, workSessionId: session.id };
    }
    const save = (streamId = agent.streamId) =>
      link(browser("POST", { agent: { ...agent, streamId }, target: choice }), context());
    expect((await save(randomUUID())).status).toBe(409);
    expect((await save()).status).toBe(201);
    expect((await save()).status).toBe(409);
    expect((await unlink(browser("DELETE", {}), context(workspaceId, automatic.id))).status).toBe(
      404,
    );
    if (type === "project") await submit(credential, replacement);
    const after = await details();
    expect(after.associations).toMatchObject([
      { agent: { agentSessionId, streamId: base.streamId }, origin: "manual", target: choice },
    ]);
    expect(
      renderToStaticMarkup(
        createElement(HerdrObservations, { data: after, names: new Map(), deviceFilter: {} }),
      ).match(/Manual link to/g),
    ).toHaveLength(2);
    await db.project.update({ where: { id: projectId }, data: { archivedAt: new Date() } });
    expect((await details()).associations).toMatchObject([{ archived: true }]);
    expect((await save(base.streamId)).status).toBe(409);
    if (type === "project") {
      await db.project.delete({ where: { id: projectId } });
      expect((await details()).associations).toEqual([]);
    }
  },
);

it("serializes manual replacement, stale unlink and intake without losing other links", async () => {
  const { id: deviceId, credential } = await device();
  const agentSessionId = randomUUID();
  const t = Date.now() - 4000;
  const base = durableBaseline([agentSessionId], t);
  const first = (await project()).id;
  const second = (await project(workspaceId, "Other project")).id;
  base.observations[0]!.projectId = first;
  await submit(credential, base);
  const where = { deviceId, workspaceId };
  const old = await db.herdrAssociation.findFirstOrThrow({ where });
  const agent = { agentSessionId, deviceId, streamId: base.streamId };
  const manual = (projectId: string) =>
    link(browser("POST", { agent, target: { type: "project", projectId } }), context());
  const next = durableBaseline([agentSessionId], t + 1000, true);
  next.observations[0]!.projectId = first;
  const [a, b, c, removed] = await Promise.all([
    manual(first),
    manual(second),
    manual(second),
    unlink(browser("DELETE", {}), context(workspaceId, old.id)),
    submit(credential, next),
  ]);
  expect(a.status).toBe(201);
  expect([b.status, c.status].sort()).toEqual([201, 409]);
  expect([200, 404]).toContain(removed.status);
  const rows = await db.herdrAssociation.findMany({ where });
  expect(rows.map((r) => r.projectId).sort()).toEqual([first, second].sort());
  expect(rows.every((r) => !r.automatic && r.streamId === base.streamId)).toBe(true);
  await db.herdrDevice.update({ where: { id: deviceId }, data: { revokedAt: new Date() } });
  await submit(credential, next, 401);
  expect((await manual((await project(workspaceId, "Third")).id)).status).toBe(409);
  expect((await snapshot()).data.associations).toHaveLength(2);
});

it("keeps monitoring during a project lock and cascades automatic links on deletion", async () => {
  const { id: deviceId, credential } = await device();
  const t = Date.now() - 4000;
  const projectId = (await project()).id;
  const base = durableBaseline([randomUUID()], t);
  base.observations[0]!.projectId = projectId;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${projectId}::uuid FOR UPDATE`;
    await submit(credential, base);
  });
  const where = { deviceId, workspaceId };
  expect(await db.herdrAssociation.count({ where })).toBe(0);
  const next = durableBaseline([randomUUID(), randomUUID()], t + 1000);
  const other = (await project(workspaceId, "Second")).id;
  next.observations[0]!.projectId = projectId;
  next.observations[1]!.projectId = other;
  await submit(credential, next);
  expect(await db.herdrAssociation.count({ where })).toBe(2);
  await db.project.update({ where: { id: projectId }, data: { archivedAt: new Date() } });
  const archived = (await snapshot()).data.associations.find(
    (a) => a.target.projectId === projectId,
  )!;
  expect(archived.archived).toBe(true);
  expect((await unlink(browser("DELETE", {}), context(workspaceId, archived.id))).status).toBe(409);
  await db.project.delete({ where: { id: projectId } });
  expect(await db.herdrAssociation.findMany({ where })).toMatchObject([{ projectId: other }]);
  await db.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId, userId } } });
  expect(await db.herdrAssociation.count({ where })).toBe(0);
  await submit(credential, next, 401);
});

it("isolates identical durable IDs by device and deletes links with the account", async () => {
  const first = await device();
  const second = await device();
  const base = durableBaseline([randomUUID()], Date.now() - 3000);
  const projectId = (await project()).id;
  base.observations[0]!.projectId = projectId;
  await submit(first.credential, base);
  const copy = structuredClone(base);
  copy.submissionId = randomUUID();
  copy.observations[0]!.projectId = (await project(workspaceId, "Second device")).id;
  await submit(second.credential, copy);
  const response = await monitor(
    browser("GET", undefined, cookie, "?profiles=true&deviceId=" + first.id),
    context(),
  );
  const detail = HerdrMonitoringDetailResponse.parse(await response.json());
  expect(detail.data.associations).toMatchObject([{ origin: "automatic", target: { projectId } }]);
  expect(JSON.stringify(detail)).not.toContain("Second device");
  expect(await db.herdrAssociation.count({ where: { userId } })).toBe(2);
  await db.workspace.delete({ where: { id: workspaceId } });
  await db.user.delete({ where: { id: userId } });
  expect(await db.herdrAssociation.count({ where: { userId } })).toBe(0);
});
