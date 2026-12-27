import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, vi } from "vitest";
import { HerdrSubmissionInput } from "@devws/contracts/herdr-values";
import * as api from "../../../cli/src/api";
import { manualClock } from "../../../cli/src/fixtures/herdr-manual-clock";
import { POST } from "@/app/api/v1/herdr/intake/route";
import type { PrismaClient } from "@/generated/prisma/client";
import * as database from "@/lib/db";
import { getHerdrMonitoring } from "@/modules/herdr/monitoring";

type ClientKind = "process" | "direct" | "shell" | "herdr";

// Only replace HTTPS and the clock. Each retry goes through authentication,
// receipt lookup and the PostgreSQL guards with the application role.
export async function connectorTrial(
  runtime: PrismaClient,
  userId: string,
  workspaceId: string,
  projectId: string,
  trial: number,
  run: (client: Awaited<ReturnType<typeof openDriver>>) => Promise<void>,
  kind: ClientKind = "process",
) {
  let directory: string;
  try {
    directory = mkdtempSync("/dev/shm/b2-");
  } catch {
    directory = mkdtempSync(join(tmpdir(), "b2-"));
  }
  const clock = manualClock(Date.now() - 30000);
  const secret = Buffer.alloc(32).toString("base64url");
  const { id: deviceId } = await runtime.herdrDevice.create({
    data: { workspaceId, userId, credentialDigest: createHash("sha256").update(secret).digest() },
    select: { id: true },
  });
  const server = "https://example.com";
  const control = controls();
  const seen = new Set<string>();
  const db = vi.spyOn(database, "getDb").mockReturnValue(runtime);
  const schema = vi.spyOn(api, "supportsSessions").mockImplementation(async () => control.support);
  const post = vi.spyOn(api, "postAcknowledgment").mockImplementation(async (url, token, body) => {
    control.attempts.push(body);
    if (control.offline) return { status: 503 };
    const input = HerdrSubmissionInput.parse(JSON.parse(body));
    if (input.kind === "heartbeat" && control.failHeartbeat) return { status: 503 };
    if (input.kind === "heartbeat" && control.delay) {
      clock.advance(control.delay);
      control.delay = 0;
    }
    await runtime.$queryRaw`SELECT set_config('herdr_test.received_at', ${new Date(clock.now()).toISOString()}, false)`;
    const response = await POST(
      new Request(url, {
        method: "POST",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
          "herdr-baseline-bound": "1",
        },
        body,
      }),
    );
    control.responses.push(response.status);
    if (control.lose && !seen.has(body)) {
      seen.add(body);
      return { status: 0 };
    }
    const minimum = response.headers.get("herdr-minimum-baseline-at");
    return {
      status: response.status,
      minimumBaselineAt: minimum ? Date.parse(minimum) : undefined,
    };
  });
  try {
    await run(
      await openDriver(
        runtime,
        userId,
        workspaceId,
        projectId,
        directory,
        deviceId,
        server,
        secret,
        clock,
        control,
        kind,
      ),
    );
    expect(control.responses.length, "trial " + trial).toBeGreaterThan(0);
  } finally {
    await control.close?.();
    post.mockRestore();
    schema.mockRestore();
    db.mockRestore();
    await runtime.$queryRaw`SELECT set_config('herdr_test.received_at', '', false)`;
    rmSync(directory, { recursive: true, force: true });
  }
}
async function openDriver(
  runtime: PrismaClient,
  userId: string,
  workspaceId: string,
  projectId: string,
  directory: string,
  deviceId: string,
  server: string,
  secret: string,
  clock: ReturnType<typeof manualClock>,
  control: ReturnType<typeof controls>,
  kind: ClientKind,
) {
  // Load the CLI in its own type environment. Next extends ProcessEnv for the web app.
  const cli = await vi.importActual<{
    openTrial: (
      directory: string,
      id: string,
      server: string,
      secret: string,
      clock: ReturnType<typeof manualClock>,
      control: { revoked: boolean },
      kind: ClientKind,
    ) => Promise<{
      read: (
        status: "working" | "blocked",
        neighbor: boolean,
        processNumber?: number,
        evidence?: "normal" | "missing" | "unchanged" | "old" | "exec",
      ) => Promise<string>;
      panes: (
        event: "pane_closed" | "pane_moved",
        duplicate: boolean,
        legacy: boolean,
      ) => Promise<void>;
      socket: (legacy?: boolean) => Promise<{
        close: () => Promise<void>;
        restart: (withdraw?: boolean) => Promise<void>;
        gap: () => Promise<void>;
        queuedIds: () => string[];
        step: (
          rows: [string, string | null, string?, number?, number?, string?][],
          elapsed?: number,
        ) => Promise<void>;
      }>;
      delivery: { interrupt: (gap: boolean) => void; baselineRetryDelay?: number };
    }>;
  }>("../../../cli/src/fixtures/herdr-trial");
  const reopen = () => cli.openTrial(directory, deviceId, server, secret, clock, control, kind);
  const { read, delivery, panes, socket: connect } = await reopen();
  async function socket(legacy = false) {
    const driver = await connect(legacy);
    control.close = driver.close;
    return driver;
  }
  const submissions = () =>
    control.attempts.map((body) => HerdrSubmissionInput.parse(JSON.parse(body)));
  const baselines = () => submissions().filter((r) => r.kind === "baseline");
  async function link(agentSessionId: string) {
    const { streamId } = await runtime.herdrDevice.findUniqueOrThrow({
      where: { id: deviceId },
      select: { streamId: true },
    });
    await runtime.herdrAssociation.create({
      data: {
        workspaceId,
        userId,
        deviceId,
        streamId: streamId!,
        agentSessionId,
        agentType: "codex",
        projectId,
      },
      select: { id: true },
    });
    return streamId!;
  }
  async function snapshot() {
    const client = runtime.$extends({
      query: {
        async $queryRaw({ args, query }) {
          if ((args as unknown as { text: string }).text.includes("statement_timestamp()"))
            return [{ checkedAt: new Date(clock.now() + 10) }];
          return query(args);
        },
      },
    });
    vi.mocked(database.getDb).mockReturnValueOnce(client as unknown as PrismaClient);
    const result = await getHerdrMonitoring(
      { authMethod: "session", userId, sessionId: randomUUID() },
      workspaceId,
      { deviceId },
    );
    const rows = await runtime.herdrAgentSession.findMany({ where: { workspaceId, deviceId } });
    return { device: result.devices[0]!, link: result.associations[0]!.agent, rows };
  }
  return {
    socket,
    panes,
    submissions,
    baselines,
    clock,
    control,
    read,
    link,
    snapshot,
    delivery,
    deviceId,
    reopen,
  };
}

function controls() {
  return {
    close: undefined as (() => Promise<void>) | undefined,
    stopAt: 0,
    support: true,
    failHeartbeat: false,
    offline: false,
    lose: false,
    revoked: false,
    delay: 0,
    attempts: [] as string[],
    responses: [] as number[],
  };
}
