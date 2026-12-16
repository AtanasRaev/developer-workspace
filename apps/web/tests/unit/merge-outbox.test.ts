import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("node:timers/promises", () => ({
  setTimeout: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("pg", () => ({ Client: vi.fn() }));

const workerUrl =
  "postgresql://devws_outbox_worker:synthetic-password@worker.invalid/devws_dev?sslmode=verify-full";
const attemptFailed = "Merge outbox worker connection attempt failed.\n";
const commandFailed =
  "Merge outbox command failed. Check the worker database connection and access.\n";
const originalArgs = process.argv;
const originalExitCode = process.exitCode;

function makeClient() {
  return {
    connect: vi.fn().mockResolvedValue(undefined),
    end: vi.fn().mockResolvedValue(undefined),
    connection: { stream: { destroy: vi.fn() } },
    on: vi.fn(),
    query: vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ name: "devws_dev", role: "devws_outbox_worker" }] })
      .mockResolvedValueOnce({ rows: [{ unhealthy: false }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ unhealthy: false }] }),
  };
}

function rejectConnect(client: ReturnType<typeof makeClient>, code?: string) {
  client.connect.mockRejectedValue(Object.assign(new Error(workerUrl), { code }));
  return client;
}

async function run(...clients: ReturnType<typeof makeClient>[]) {
  for (const client of clients) {
    vi.mocked(Client).mockImplementationOnce(function () {
      return client as unknown as Client;
    });
  }
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  await import("../../scripts/merge-outbox.ts");
  return { exitCode: process.exitCode, stderr, stdout };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.stubEnv("DEVWS_OUTBOX_WORKER_DATABASE_URL", workerUrl);
  process.argv = originalArgs.slice(0, 2);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  process.argv = originalArgs;
  process.exitCode = originalExitCode;
});

it("connects once, verifies the session, and processes the batch", async () => {
  const client = makeClient();
  const { exitCode, stderr, stdout } = await run(client);

  expect(exitCode).toBe(0);
  expect(Client).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      database: "devws_dev",
      user: "devws_outbox_worker",
      ssl: { rejectUnauthorized: true },
      connectionTimeoutMillis: 10_000,
    }),
  );
  expect(client.connect).toHaveBeenCalledBefore(client.query);
  expect(client.query).toHaveBeenNthCalledWith(
    1,
    "SELECT current_database() AS name, current_user AS role",
  );
  expect(client.query).toHaveBeenNthCalledWith(
    3,
    "SELECT id, token FROM public.merge_outbox_claim()",
  );
  expect(client.end).toHaveBeenCalledTimes(1);
  expect(delay).not.toHaveBeenCalled();
  expect(stderr).not.toHaveBeenCalled();
  expect(stdout).toHaveBeenCalledExactlyOnceWith("Selected 0 events. Delivered 0 events.\n");
});

it("closes a failed client before waiting and connecting a new client", async () => {
  const failed = rejectConnect(makeClient(), "ECONNRESET");
  const next = makeClient();
  const { exitCode, stderr } = await run(failed, next);

  expect(exitCode).toBe(0);
  expect(Client).toHaveBeenCalledTimes(2);
  expect(failed.query).not.toHaveBeenCalled();
  expect(failed.connection.stream.destroy).toHaveBeenCalledExactlyOnceWith();
  expect(failed.connection.stream.destroy).toHaveBeenCalledBefore(failed.end);
  expect(failed.end).toHaveBeenCalledBefore(vi.mocked(delay));
  expect(delay).toHaveBeenCalledExactlyOnceWith(1_000);
  expect(delay).toHaveBeenCalledBefore(next.connect);
  expect(next.query).toHaveBeenCalledTimes(4);
  expect(next.end).toHaveBeenCalledTimes(1);
  expect(stderr).toHaveBeenCalledExactlyOnceWith(attemptFailed);
});

it("ends every failed client and exits with an error after three attempts", async () => {
  const clients = Array.from({ length: 3 }, () => rejectConnect(makeClient()));
  const { exitCode, stderr } = await run(...clients);

  expect(exitCode).toBe(1);
  expect(Client).toHaveBeenCalledTimes(3);
  for (const client of clients) {
    expect(client.connect).toHaveBeenCalledTimes(1);
    expect(client.connection.stream.destroy).toHaveBeenCalledTimes(1);
    expect(client.end).toHaveBeenCalledTimes(1);
    expect(client.query).not.toHaveBeenCalled();
  }
  expect(vi.mocked(delay).mock.calls).toEqual([[1_000], [2_000]]);
  expect(stderr.mock.calls).toEqual([
    [attemptFailed],
    [attemptFailed],
    [attemptFailed],
    [commandFailed],
  ]);
});

it.each(["28P01", "28000"])("does not retry authentication failure %s", async (code) => {
  const failed = rejectConnect(makeClient(), code);
  const { exitCode, stderr } = await run(failed);

  expect(exitCode).toBe(1);
  expect(Client).toHaveBeenCalledTimes(1);
  expect(failed.connection.stream.destroy).toHaveBeenCalledTimes(1);
  expect(failed.end).toHaveBeenCalledTimes(1);
  expect(failed.query).not.toHaveBeenCalled();
  expect(delay).not.toHaveBeenCalled();
  expect(stderr.mock.calls).toEqual([[attemptFailed], [commandFailed]]);
});

it.each(["session check", "batch claim"])(
  "does not retry a connection error during the %s",
  async (step) => {
    const client = makeClient();
    const error = Object.assign(new Error(workerUrl), { code: "ECONNRESET" });
    client.query.mockReset();
    const queryCount = step === "session check" ? 1 : 3;
    if (step === "batch claim") {
      client.query
        .mockResolvedValueOnce({ rows: [{ name: "devws_dev", role: "devws_outbox_worker" }] })
        .mockResolvedValueOnce({ rows: [{ unhealthy: false }] });
    }
    client.query.mockRejectedValueOnce(error);
    const { exitCode, stderr } = await run(client);

    expect(exitCode).toBe(1);
    expect(Client).toHaveBeenCalledTimes(1);
    expect(client.query).toHaveBeenCalledTimes(queryCount);
    expect(client.end).toHaveBeenCalledTimes(1);
    expect(delay).not.toHaveBeenCalled();
    expect(stderr).toHaveBeenCalledExactlyOnceWith(commandFailed);
  },
);
