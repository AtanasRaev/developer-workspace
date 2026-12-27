import type { Readable } from "node:stream";
import {
  HerdrMonitoringDetailReader,
  HerdrMonitoringSummaryReader,
  herdrDeviceListLimit,
} from "@devws/contracts/herdr-monitoring";
import { HerdrId } from "@devws/contracts/herdr-values";
import cliPackage from "../package.json" with { type: "json" };
import { field, requestLocalMonitoring } from "./api.ts";
import { CliError } from "./error.ts";
import { isObject } from "./herdr-discovery-contract.ts";
import { readLocalJsonLines } from "./local-json-lines.ts";
import { requirePrivateDiagnostics } from "./private-diagnostics.ts";
import { parseOrigin } from "./state.ts";

const protocolVersions = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;
const resultLimit = 50;
const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const tools = [
  {
    name: "monitor_devices",
    description: "Read device freshness and observation coverage in the selected workspace.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations,
  },
  {
    name: "monitor_device",
    description: "Read recent observations, activity, attention, and links for one device.",
    inputSchema: {
      type: "object",
      properties: { deviceId: { type: "string", format: "uuid" } },
      required: ["deviceId"],
      additionalProperties: false,
    },
    annotations,
  },
] as const;

type Monitoring = ReturnType<typeof HerdrMonitoringDetailReader.parse>["data"];
type Device = Monitoring["devices"][number];

function deviceStatus({
  id,
  freshness,
  coverage,
  lastHeartbeatAt,
  streamId,
}: Pick<Device, "id" | "freshness" | "coverage" | "lastHeartbeatAt" | "streamId">) {
  return { id, freshness, coverage, lastHeartbeatAt, streamId };
}

function bounded<T>(items: readonly T[], mapped: (item: T) => unknown, truncated = false) {
  return {
    items: items.slice(0, resultLimit).map(mapped),
    truncated: truncated || items.length > resultLimit,
  };
}

function deviceDetails(
  device: Device,
  associations: Monitoring["associations"],
  associationsTruncated: boolean,
) {
  const reading = ({
    agentSessionId,
    agentType,
    status,
    observedAt,
  }: Device["readings"][number]) => ({ agentSessionId, agentType, status, observedAt });
  const activity = ({
    agentType,
    sessions,
    observations,
    attentionEvents,
    finishedTurns,
    observedMilliseconds,
  }: Device["activity"]["byAgentType"][number]) => ({
    agentType,
    sessions,
    observations,
    attentionEvents,
    ...(finishedTurns === undefined ? {} : { finishedTurns }),
    observedMilliseconds,
  });

  return {
    ...deviceStatus(device),
    readings: bounded(device.readings, reading, device.readingsTruncated),
    history: bounded(
      device.history,
      (entry) =>
        entry.kind === "observation"
          ? { kind: entry.kind, streamId: entry.streamId, ...reading(entry) }
          : { kind: entry.kind, streamId: entry.streamId, receivedAt: entry.receivedAt },
      device.historyTruncated,
    ),
    activity: {
      windowStart: device.activity.windowStart,
      limited: device.activity.limited,
      byAgentType: bounded(device.activity.byAgentType, activity),
      byProject: bounded(
        device.activity.byProject,
        ({ projectId, byAgentType }) => ({
          projectId,
          byAgentType: bounded(byAgentType, activity),
        }),
        associationsTruncated,
      ),
    },
    attention: bounded(
      device.attention,
      ({ agentSessionId, agentType, observedAt }) => ({
        agentSessionId,
        agentType,
        observedAt,
      }),
      device.attentionTruncated,
    ),
    associations: bounded(
      associations,
      ({ id, agent: { deviceId, streamId, agentSessionId }, target, archived }) => ({
        id,
        agent: { deviceId, streamId, agentSessionId },
        target,
        archived,
      }),
      associationsTruncated,
    ),
  };
}

function empty(params: unknown) {
  return params === undefined || (isObject(params) && Object.keys(params).length === 0);
}

function toolResult(structuredContent: object, isError = false) {
  return {
    content: [{ type: "text", text: JSON.stringify(structuredContent) }],
    structuredContent,
    isError,
  };
}

async function readMonitoring(url: URL, cookie: string | undefined, deviceId?: string) {
  const unavailable = () => toolResult({ status: "unavailable" }, true);
  if (!cookie) return unavailable();

  const target = new URL(url);
  if (deviceId) target.searchParams.set("deviceId", deviceId);
  else target.searchParams.set("deviceLimit", String(herdrDeviceListLimit));
  const result = await requestLocalMonitoring(target, cookie).catch(() => undefined);
  if (result?.status !== 200) return unavailable();

  if (!deviceId) {
    const parsed = HerdrMonitoringSummaryReader.safeParse(result.body);
    if (!parsed.success) return unavailable();
    const { checkedAt, devices, devicesTruncated } = parsed.data.data;
    return toolResult({
      checkedAt,
      devices: devices.map(deviceStatus),
      truncated: devicesTruncated,
    });
  }

  const parsed = HerdrMonitoringDetailReader.safeParse(result.body);
  if (!parsed.success) return unavailable();
  const { checkedAt, devices, associations, associationsTruncated } = parsed.data.data;
  const device = devices[0];
  if (device?.id !== deviceId || associations.some(({ agent }) => agent.deviceId !== deviceId)) {
    return unavailable();
  }
  return toolResult({
    checkedAt,
    device: deviceDetails(device, associations, associationsTruncated),
  });
}

export async function runHerdrMcp(
  args: readonly string[],
  output: (message: string) => void | Promise<void>,
  input: Readable = process.stdin,
  env: NodeJS.ProcessEnv = process.env,
) {
  requirePrivateDiagnostics();
  const [serverOption, server, workspaceOption, workspaceId] = args;
  if (
    args.length !== 4 ||
    serverOption !== "--server" ||
    workspaceOption !== "--workspace" ||
    !workspaceId ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(workspaceId)
  ) {
    throw new CliError("Use workspace herdr mcp --server <loopback-origin> --workspace <id>.");
  }
  const origin = new URL(parseOrigin(server, true));
  if (origin.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(origin.hostname)) {
    throw new CliError("Use a literal loopback HTTP origin.");
  }
  const url = new URL(`/api/v1/workspaces/${workspaceId}/herdr-monitoring`, origin);
  const cookie = env.DEVWS_MCP_SESSION_COOKIE;
  if (
    cookie !== undefined &&
    !/^better-auth\.session_token=[A-Za-z0-9_.%+~/-]{1,2048}$/.test(cookie)
  ) {
    throw new CliError("The local monitoring session is invalid.");
  }

  let state: "new" | "initializing" | "ready" = "new";
  for await (const request of readLocalJsonLines(input, 8192)) {
    const id = field(request, "id");
    const method = field(request, "method");
    const params = field(request, "params");
    const requestId = typeof id === "number" && Number.isSafeInteger(id) ? id : null;
    const respond = (body: { result: object } | { error: { code: number; message: string } }) =>
      output(JSON.stringify({ jsonrpc: "2.0", id: requestId, ...body }));
    const error = (code: number, message: string) => respond({ error: { code, message } });

    if (typeof request === "symbol") await error(-32700, "Invalid JSON frame.");
    else if (
      field(request, "jsonrpc") !== "2.0" ||
      typeof method !== "string" ||
      (id !== undefined && requestId === null)
    ) {
      await error(-32600, "Invalid request.");
    } else if (id === undefined) {
      if (state === "initializing" && method === "notifications/initialized" && empty(params)) {
        state = "ready";
      }
    } else if (method === "initialize" && state === "new") {
      const version = field(params, "protocolVersion");
      const client = field(params, "clientInfo");
      if (
        typeof version !== "string" ||
        !isObject(field(params, "capabilities")) ||
        typeof field(client, "name") !== "string" ||
        typeof field(client, "version") !== "string"
      ) {
        await error(-32602, "Invalid initialization.");
        continue;
      }
      state = "initializing";
      await respond({
        result: {
          protocolVersion:
            protocolVersions.find((candidate) => candidate === version) ?? protocolVersions[0],
          capabilities: { tools: {} },
          serverInfo: { name: "devaxis-monitoring", version: cliPackage.version },
        },
      });
    } else if (method === "ping" && empty(params)) {
      await respond({ result: {} });
    } else if (state !== "ready") {
      await error(-32600, "Initialize the connection.");
    } else if (method === "tools/list" && empty(params)) {
      await respond({ result: { tools } });
    } else if (method === "tools/call") {
      const name = field(params, "name");
      const args = field(params, "arguments");
      if (
        !isObject(params) ||
        Object.keys(params).some((key) => key !== "name" && key !== "arguments")
      ) {
        await error(-32602, "Invalid tool arguments.");
      } else if (name === "monitor_devices" && empty(args)) {
        await respond({ result: await readMonitoring(url, cookie) });
      } else if (name === "monitor_device" && isObject(args) && Object.keys(args).length === 1) {
        const device = HerdrId.safeParse(args.deviceId);
        if (!device.success) await error(-32602, "Invalid tool arguments.");
        else await respond({ result: await readMonitoring(url, cookie, device.data) });
      } else {
        await error(-32602, "Invalid tool or arguments.");
      }
    } else if (method === "tools/list" || method === "ping" || method === "initialize") {
      await error(-32602, "Invalid request parameters.");
    } else {
      await error(-32601, "Method unavailable.");
    }
  }
}
