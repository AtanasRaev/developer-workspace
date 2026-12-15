import assert from "node:assert/strict";
import { chmod, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { endpointIdentity, exchangeHerdr } from "./herdr-ipc.ts";
import { fakeHerdr, until } from "./fixtures/herdr-server.ts";
import fixture from "./fixtures/herdr-0.9.5.json" with { type: "json" };

const skip = process.platform === "win32" || process.geteuid?.() === 0;
const connect = (endpoint: string, permitted = () => true) => ({
  endpoint,
  identity: endpointIdentity(endpoint),
  signal: new AbortController().signal,
  permitted,
});

test("Unix transport sends one fixed request and reads a split JSON line", { skip }, async (t) => {
  const fake = await fakeHerdr(t);
  const pending = exchangeHerdr(connect(fake.endpoint), "ping");
  await until(() => fake.calls.length === 1);
  const { request, socket } = fake.calls[0]!;
  assert.deepEqual(request, { id: "connector:1", method: "ping", params: {} });
  const line = JSON.stringify({ id: request.id, result: fixture.ping.result });
  socket.write(line.slice(0, 7));
  socket.end(line.slice(7) + "\n");
  assert.deepEqual(await pending, fixture.ping.result);
});

test(
  "Unix transport checks approval and rejects unsafe endpoints without sending data",
  { skip },
  async (t) => {
    const fake = await fakeHerdr(t);
    const connection = connect(fake.endpoint);
    const directory = dirname(fake.endpoint);
    const alias = join(directory, "alias");
    await symlink(fake.endpoint, alias);
    assert.throws(() => endpointIdentity(alias), { message: "HERDR_UNSAFE_ENDPOINT" });
    await chmod(fake.endpoint, 0o660);
    await assert.rejects(exchangeHerdr(connection, "agent.list"), {
      message: "HERDR_UNSAFE_ENDPOINT",
    });
    await chmod(fake.endpoint, 0o600);
    await chmod(directory, 0o750);
    assert.throws(() => endpointIdentity(fake.endpoint), { message: "HERDR_UNSAFE_ENDPOINT" });
    await chmod(directory, 0o700);
    await assert.rejects(
      exchangeHerdr(
        connect(fake.endpoint, () => false),
        "ping",
      ),
      {
        message: "HERDR_APPROVAL_REQUIRED",
      },
    );
    assert.deepEqual(fake.calls, []);
  },
);

test("Unix transport bounds a partial line and returns a fixed error", { skip }, async (t) => {
  const fake = await fakeHerdr(t);
  const pending = exchangeHerdr(connect(fake.endpoint), "ping");
  await until(() => fake.calls.length === 1);
  fake.calls[0]!.socket.write("SENSITIVE_".repeat(32_768));
  await assert.rejects(pending, { message: "HERDR_READ_FAILED" });
});
