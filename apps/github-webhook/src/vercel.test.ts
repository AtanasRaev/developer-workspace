import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createServer as createTlsServer } from "node:tls";
import pg, { type PoolClient } from "pg";
import deployedRoute from "../api/github/webhook.ts";
import {
  createReceiverDatabase,
  hostedReceiverDatabaseConfig,
  receiverDatabaseConfig,
} from "./database.ts";
import { maxBodyBytes, requestTimeoutMs, type Ingest } from "./receiver.ts";
import {
  createAppWebhookHandler,
  hostedAppRoute,
  createHostedConfiguration,
  createVercelWebhookHandler,
} from "./vercel.ts";

const endpoint = "https://receiver.example/api/github/webhook";
const host = "ep-synthetic.us-east-2.aws.neon.tech";
const credential = randomBytes(24).toString("hex");
const hostedUrl = new URL(
  `postgresql://devws_webhook_receiver@${host}/devws_dev?sslmode=verify-full`,
);
hostedUrl.password = credential;
const idleTimeoutMs = 5_000;
const secret = Buffer.alloc(43, "s");
const repository = { id: 44, owner: { id: 33 } };
const body = JSON.stringify(
  {
    action: "closed",
    installation: { id: 22 },
    repository,
    number: 7,
    pull_request: {
      number: 7,
      state: "closed",
      merged: true,
      merged_at: "2026-02-01T10:11:12Z",
      base: { repo: repository },
    },
  },
  null,
  2,
);

function signed(data: string, event = "pull_request", key = secret) {
  return new Headers({
    "content-type": "application/json",
    "x-github-delivery": randomUUID(),
    "x-github-event": event,
    "x-hub-signature-256": `sha256=${createHmac("sha256", key).update(data).digest("hex")}`,
  });
}

function post(data: string, headers = signed(data)) {
  return new Request(endpoint, { method: "POST", headers, body: data });
}

function postStream(body: ReadableStream<Uint8Array>, headers: Headers) {
  const init: RequestInit & { duplex: "half" } = { method: "POST", headers, body, duplex: "half" };
  return new Request(endpoint, init);
}

function handler(ingest: Ingest, timeout?: number) {
  return createVercelWebhookHandler(() => ({ secret, ingest }), timeout);
}

async function check(response: Response, status: number, outcome: string) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(
    await response.json(),
    outcome === "accepted" ? { outcome, marker: "pending" } : { outcome },
  );
}

function postgresMessage(type: string, payload: Buffer) {
  const header = Buffer.alloc(5);
  header.write(type);
  header.writeUInt32BE(payload.length + 4, 1);
  return Buffer.concat([header, payload]);
}

const ready = Buffer.concat([
  postgresMessage("R", Buffer.alloc(4)),
  postgresMessage("Z", Buffer.from("I")),
]);

function readQueryMessages(socket: Socket, onSync: () => void, onTerminate?: () => void) {
  let pending = Buffer.alloc(0);
  socket.on("data", (data: Buffer) => {
    pending = Buffer.concat([pending, data]);
    while (pending.length >= 5) {
      const length = pending.readUInt32BE(1) + 1;
      if (pending.length < length) break;
      if (pending[0] === "S".charCodeAt(0)) onSync();
      if (pending[0] === "X".charCodeAt(0)) onTerminate?.();
      pending = pending.subarray(length);
    }
  });
}

function loopbackTlsFixture(): Buffer {
  const dir = mkdtempSync(join(tmpdir(), "devws-webhook-tls-"));
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
        "-days",
        "1",
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stdio: "ignore" },
    );
    return Buffer.concat([readFileSync(key), readFileSync(cert)]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function loopbackDatabase(
  t: TestContext,
  start: (socket: Socket, index: number) => void,
  tls?: { fixture: Buffer; negotiation: "direct" | "postgres" },
) {
  const connections: { closedAt?: number }[] = [];
  const openSockets = new Set<Socket>();
  function onConnection(socket: Socket) {
    const index = connections.length;
    const connection: (typeof connections)[number] = {};
    connections.push(connection);
    openSockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => {
      connection.closedAt = performance.now();
      openSockets.delete(socket);
    });
    let startup = Buffer.alloc(0);
    function receiveStartup(data: Buffer) {
      startup = Buffer.concat([startup, data]);
      if (startup.length < 4 || startup.length < startup.readUInt32BE(0)) return;
      socket.off("data", receiveStartup);
      start(socket, index);
    }
    socket.on("data", receiveStartup);
  }
  const tlsServer = tls
    ? createTlsServer(
        { key: tls.fixture, cert: tls.fixture, allowHalfOpen: true, ALPNProtocols: ["postgresql"] },
        onConnection,
      )
    : undefined;
  const server =
    tls?.negotiation === "postgres" && tlsServer
      ? createServer({ allowHalfOpen: true }, (socket) => {
          openSockets.add(socket);
          socket.on("error", () => {});
          socket.once("close", () => openSockets.delete(socket));
          socket.on("readable", function readSslRequest() {
            const request = socket.read(8) as Buffer | null;
            if (!request) return;
            socket.off("readable", readSslRequest);
            assert.equal(request.readUInt32BE(0), 8);
            assert.equal(request.readUInt32BE(4), 80877103);
            socket.write("S");
            tlsServer.emit("connection", socket);
          });
        })
      : (tlsServer ?? createServer(onConnection));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const url = new URL(`postgresql://test@127.0.0.1:${address.port}/webhook_test`);
  url.password = credential;
  const config = receiverDatabaseConfig(url.href);
  if (tls) {
    config.ssl = { ca: tls.fixture };
    config.sslnegotiation = tls.negotiation;
  }
  const database = createReceiverDatabase(
    { ...config, max: 2, idleTimeoutMillis: idleTimeoutMs },
    "devws_webhook",
  );
  let shutdown: Promise<void> | undefined;
  const end = () => (shutdown ??= database.end());
  t.after(async () => {
    for (const socket of openSockets) socket.destroy();
    await Promise.all([end(), new Promise<void>((resolve) => server.close(() => resolve()))]);
  });
  return { fetch: handler(database.ingest), connections, end };
}

test("handles a fatal client error in the same write as startup completion", async (t) => {
  const fatal = postgresMessage("E", Buffer.from("SFATAL\0C57P01\0Msynthetic shutdown\0\0"));
  const connect = t.mock.method(pg.Pool.prototype, "connect");
  const poolEvents = t.mock.method(pg.Pool.prototype, "emit");
  const query = t.mock.method(pg.Client.prototype, "query");
  const db = await loopbackDatabase(t, (socket) => socket.end(Buffer.concat([ready, fatal])));

  await check(await db.fetch(post(body)), 503, "temporarily_unavailable");
  assert.equal(connect.mock.callCount(), 1);
  assert.equal(db.connections.length, 1);
  assert.equal(query.mock.callCount(), 0);
  assert.deepEqual(
    poolEvents.mock.calls
      .filter(({ arguments: args }) => args[0] === "release")
      .map(({ arguments: args }) => args[1]),
    [true],
  );
});

test("closes failed startup sockets even when the server keeps them open", async (t) => {
  const unavailable = postgresMessage(
    "E",
    Buffer.from("SFATAL\0C57P03\0Msynthetic startup failure\0\0"),
  );
  const query = t.mock.method(pg.Client.prototype, "query");
  const db = await loopbackDatabase(t, (socket) => {
    socket.write(unavailable);
  });

  const enteredAt = performance.now();
  await check(await db.fetch(post(body)), 503, "temporarily_unavailable");
  assert.equal(db.connections.length, 2);
  assert.equal(query.mock.callCount(), 0);
  const deadline = enteredAt + requestTimeoutMs;
  while (db.connections.some(({ closedAt }) => !closedAt) && performance.now() < deadline) {
    await delay(10);
  }
  for (const connection of db.connections) {
    assert.ok(
      connection.closedAt && connection.closedAt <= deadline,
      "startup socket outlived deadline",
    );
  }
});

for (const halfOpen of [false, true]) {
  test(`destroys the local stream after a statement error with a ${halfOpen ? "half-open TLS" : "silent TCP"} peer`, async (t) => {
    const failure = Buffer.concat([
      postgresMessage("E", Buffer.from("SERROR\0C57014\0Msynthetic statement cancellation\0\0")),
      postgresMessage("Z", Buffer.from("I")),
    ]);
    const connect = t.mock.method(pg.Pool.prototype, "connect");
    const poolEvents = t.mock.method(pg.Pool.prototype, "emit");
    const query = t.mock.method(pg.Client.prototype, "query");
    // This certificate and key are only for the loopback test server.
    const tlsFixture = halfOpen ? loopbackTlsFixture() : undefined;
    let syncs = 0;
    const db = await loopbackDatabase(
      t,
      (socket) => {
        socket.write(ready);
        readQueryMessages(socket, () => {
          syncs += 1;
          if (syncs === 1) {
            socket.write(failure);
            if (!halfOpen) socket.pause();
          }
        });
      },
      tlsFixture && { fixture: tlsFixture, negotiation: "direct" },
    );

    const request = post(body);
    const deadline = performance.now() + requestTimeoutMs;
    await check(await db.fetch(request), 503, "temporarily_unavailable");
    assert.equal(connect.mock.callCount(), 1);
    assert.equal(db.connections.length, 1);
    assert.equal(query.mock.callCount(), 1);
    assert.equal(syncs, 1);
    const releases = poolEvents.mock.calls.filter(({ arguments: args }) => args[0] === "release");
    assert.equal(releases.length, 1);
    const [, discard, client] = releases[0]!.arguments as [string, boolean, PoolClient];
    assert.equal(discard, true);
    assert.ok(client.connection.stream.destroyed, "discard must destroy the local stream");
    assert.ok(performance.now() < deadline, "local stream outlived the request deadline");
  });
}

test(
  "destroys evicted and shutdown streams with a half-open PostgreSQL TLS peer",
  { timeout: 10_000 },
  async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const poolEvents = t.mock.method(pg.Pool.prototype, "emit");
    const fixture = loopbackTlsFixture();
    const field = Buffer.alloc(18);
    field.writeUInt32BE(25, 6); // PostgreSQL text type.
    field.writeInt16BE(-1, 10);
    field.writeInt32BE(-1, 12);
    const accepted = Buffer.concat([
      postgresMessage("1", Buffer.alloc(0)), // ParseComplete
      postgresMessage("2", Buffer.alloc(0)), // BindComplete
      postgresMessage("T", Buffer.concat([Buffer.from("\x00\x01outcome\x00"), field])),
      postgresMessage("D", Buffer.from("\x00\x01\x00\x00\x00\x08accepted")),
      postgresMessage("C", Buffer.from("SELECT 1\x00")),
      postgresMessage("Z", Buffer.from("I")),
    ]);
    const terminations: Promise<void>[] = [];
    const db = await loopbackDatabase(
      t,
      (socket) => {
        socket.write(ready);
        terminations.push(
          new Promise((resolve) =>
            readQueryMessages(socket, () => socket.write(accepted), resolve),
          ),
        );
      },
      { fixture, negotiation: "postgres" },
    );

    async function sendPair() {
      const responses = await Promise.all([db.fetch(post(body)), db.fetch(post(body))]);
      await Promise.all(responses.map((response) => check(response, 200, "accepted")));
    }

    function clients(event: "acquire" | "release") {
      return poolEvents.mock.calls
        .filter(({ arguments: args }) => args[0] === event)
        .map(({ arguments: args }) => args[event === "acquire" ? 1 : 2] as PoolClient);
    }

    await sendPair();
    await sendPair();
    assert.equal(db.connections.length, 2, "the second pair must reuse both clients");
    const firstClients = new Set(clients("acquire"));
    assert.equal(firstClients.size, 2);
    for (const client of firstClients) assert.equal(client.connection.stream.destroyed, false);

    t.mock.timers.tick(idleTimeoutMs);
    await Promise.all(terminations);
    t.mock.timers.tick(150);
    for (const client of firstClients)
      assert.ok(client.connection.stream.destroyed, "idle eviction must close the local stream");

    await sendPair();
    assert.equal(db.connections.length, 4);
    const secondClients = clients("acquire").slice(4);
    t.mock.timers.tick(idleTimeoutMs);
    await Promise.all(terminations);
    t.mock.timers.tick(150);
    for (const client of secondClients)
      assert.ok(client.connection.stream.destroyed, "idle eviction must close the local stream");

    await sendPair();
    assert.equal(db.connections.length, 6);
    const lastClients = clients("acquire").slice(6);
    await db.end();
    await Promise.all(terminations);
    t.mock.timers.tick(150);
    for (const client of lastClients)
      assert.ok(client.connection.stream.destroyed, "pool shutdown must close the local stream");

    const acquired = clients("acquire");
    const released = clients("release");
    assert.equal(acquired.length, 8);
    assert.equal(released.length, 8);
    for (const client of new Set(acquired)) {
      assert.equal(
        released.filter((releasedClient) => releasedClient === client).length,
        acquired.filter((acquiredClient) => acquiredClient === client).length,
      );
    }
  },
);

test("rejects a third request with a slow body and closes all stalled sockets by its deadline", async (t) => {
  const connect = t.mock.method(pg.Pool.prototype, "connect");
  const query = t.mock.method(pg.Client.prototype, "query");
  const db = await loopbackDatabase(t, (socket, index) => {
    if (index >= 2) return; // A replacement connection would stall at startup.
    const startupTimer = setTimeout(() => socket.write(ready), 3_000);
    socket.once("close", () => clearTimeout(startupTimer));
    // Leave the queries unanswered so the query timeouts release the two pool slots.
  });

  const first = db.fetch(post(body));
  const second = db.fetch(post(body));
  await delay(100);
  let bodyReadAt = 0;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      await delay(2_400);
      bodyReadAt = performance.now();
      controller.enqueue(Buffer.from(body));
      controller.close();
    },
  });
  const enteredAt = performance.now();
  const third = await db.fetch(postStream(stream, signed(body)));
  const respondedAt = performance.now();
  await check(third, 503, "temporarily_unavailable");
  await check(await first, 503, "temporarily_unavailable");
  await check(await second, 503, "temporarily_unavailable");

  const deadline = enteredAt + requestTimeoutMs;
  await delay(Math.max(0, Math.ceil(deadline - performance.now())));
  assert.ok(bodyReadAt >= enteredAt + 2_350, "third request must finish reading the slow body");
  assert.ok(
    respondedAt >= bodyReadAt && respondedAt - enteredAt < 3_000,
    "third request must return without waiting for a slot",
  );
  assert.equal(connect.mock.callCount(), 2);
  assert.equal(query.mock.callCount(), 2);
  assert.equal(db.connections.length, 2);
  for (const connection of db.connections) {
    assert.ok(connection.closedAt && connection.closedAt <= deadline, "socket outlived deadline");
  }
});

function fakeDatabase(
  t: TestContext,
  attempts: ((timeoutMs: number) => void | Promise<void>)[],
  runQuery: () => Promise<{ rows: unknown[] }> = async () => ({ rows: [{ outcome: "accepted" }] }),
) {
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const query = t.mock.fn(runQuery);
  const release = t.mock.fn<(destroy?: boolean) => void>();
  const destroyStream = t.mock.fn();
  let nextAttempt = 0;
  const connect = t.mock.method(
    pg.Pool.prototype,
    "connect",
    function (this: pg.Pool, callback: Parameters<pg.Pool["connect"]>[0]) {
      const attempt = attempts[nextAttempt++];
      assert.ok(attempt, "unexpected connection attempt");
      void (async () => attempt(this.options.connectionTimeoutMillis!))().then(
        () => {
          const client = Object.assign(new EventEmitter(), {
            query,
            release,
            connection: { stream: { destroy: destroyStream } },
          });
          callback(undefined, client as unknown as PoolClient, release);
        },
        (error: Error) => callback(error, undefined, release),
      );
    },
  );
  const config = hostedReceiverDatabaseConfig(hostedUrl.href, host);
  const database = createReceiverDatabase(config, "devws_webhook");
  t.after(() => database.end());
  return {
    fetch: handler(database.ingest),
    recheck: database.recheck,
    saveMerge: database.saveMerge,
    connect,
    query,
    release,
    destroyStream,
    advance(ms: number) {
      now += ms;
    },
  };
}

test("accepts a first connection that needs two seconds to start", async (t) => {
  const db = fakeDatabase(t, [
    (timeoutMs) => {
      assert.ok(timeoutMs > 2_000);
      db.advance(2_000);
    },
  ]);
  await check(await db.fetch(post(body)), 200, "accepted");
  assert.equal(db.connect.mock.callCount(), 1);
  assert.equal(db.query.mock.callCount(), 1);
  assert.deepEqual(db.release.mock.calls[0]?.arguments, [false]);
  assert.equal(db.destroyStream.mock.callCount(), 0);
});

test("retries a connection failure before sending the statement once", async (t) => {
  const db = fakeDatabase(t, [
    () => {
      throw new Error("synthetic connection failure");
    },
    () => {},
  ]);
  await check(await db.fetch(post(body)), 200, "accepted");
  assert.equal(db.connect.mock.callCount(), 2);
  assert.equal(db.query.mock.callCount(), 1);
});

test("returns 503 without starting a retry that would exceed the request deadline", async (t) => {
  const db = fakeDatabase(t, [
    () => {
      db.advance(500);
      throw new Error("synthetic connection failure");
    },
  ]);
  await check(await db.fetch(post(body)), 503, "temporarily_unavailable");
  assert.equal(db.connect.mock.callCount(), 1);
  assert.equal(db.query.mock.callCount(), 0);
});

test("returns 503 without touching the pool when the first checkout would exceed the deadline", async (t) => {
  const db = fakeDatabase(t, []);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      db.advance(501);
      controller.enqueue(Buffer.from(body));
      controller.close();
    },
  });
  await check(await db.fetch(postStream(stream, signed(body))), 503, "temporarily_unavailable");
  assert.equal(db.connect.mock.callCount(), 0);
  assert.equal(db.query.mock.callCount(), 0);
});

test("returns 503 without touching a full pool and recovers when a slot is free", async (t) => {
  let freeCheckouts!: () => void;
  const holdCheckouts = new Promise<void>((resolve) => {
    freeCheckouts = resolve;
  });
  const db = fakeDatabase(t, [() => holdCheckouts, () => holdCheckouts, () => {}]);
  const first = db.fetch(post(body));
  const second = db.fetch(post(body));
  try {
    await check(await db.fetch(post(body)), 503, "temporarily_unavailable");
    assert.equal(db.connect.mock.callCount(), 2);
  } finally {
    freeCheckouts();
    await Promise.all([first, second]);
  }
  await check(await first, 200, "accepted");
  await check(await second, 200, "accepted");
  await check(await db.fetch(post(body)), 200, "accepted");
  assert.equal(db.connect.mock.callCount(), 3);
});

test("returns 503 and discards the connection after a query failure without retrying", async (t) => {
  const db = fakeDatabase(t, [() => {}], async () => {
    throw new Error("synthetic query failure");
  });
  await check(await db.fetch(post(body)), 503, "temporarily_unavailable");
  assert.equal(db.connect.mock.callCount(), 1);
  assert.equal(db.query.mock.callCount(), 1);
  assert.deepEqual(db.release.mock.calls[0]?.arguments, [true]);
  assert.equal(db.destroyStream.mock.callCount(), 1);
});

test("returns 503 at the request deadline and discards a connection with a stalled query", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let startQuery!: () => void;
  const queryStarted = new Promise<void>((resolve) => {
    startQuery = resolve;
  });
  const db = fakeDatabase(t, [() => {}], () => {
    startQuery();
    return new Promise(() => {});
  });
  const response = db.fetch(post(body));
  await queryStarted;
  db.advance(6_250);
  t.mock.timers.tick(6_250);
  await check(await response, 503, "temporarily_unavailable");
  assert.equal(db.connect.mock.callCount(), 1);
  assert.equal(db.query.mock.callCount(), 1);
  assert.deepEqual(db.release.mock.calls[0]?.arguments, [true]);
  assert.equal(db.destroyStream.mock.callCount(), 1);
});

test("Vercel route exports the Fetch entry point and rejects other paths and methods", async () => {
  const request = new Request(endpoint);
  const response = await deployedRoute.fetch(request);
  assert.equal(response.headers.get("allow"), "POST");
  await check(response, 405, "invalid_method");
  for (const suffix of ["/extra", "?extra=1", "?"]) {
    await check(await deployedRoute.fetch(new Request(endpoint + suffix)), 404, "unknown_path");
  }
  const offline = createVercelWebhookHandler(createHostedConfiguration({}));
  await check(await offline(post(body)), 503, "temporarily_unavailable");
});

test("Vercel verifies original bytes before parsing, never ingests malformed requests, and redacts errors", async () => {
  const seen = new Set<string>();
  const fetch = handler(async ({ deliveryId }) => {
    if (seen.has(deliveryId)) return "duplicate";
    seen.add(deliveryId);
    return "accepted";
  });
  const headers = signed(body);
  await check(await fetch(post(body, headers)), 200, "accepted");
  await check(await fetch(post(body, headers)), 200, "duplicate");
  await check(await fetch(post(body + " ", headers)), 401, "invalid_signature");
  await check(await fetch(post("invalid JSON", headers)), 401, "invalid_signature");
  await check(await fetch(post("invalid JSON")), 400, "invalid_payload");
  const duplicate = signed(body);
  duplicate.append("x-hub-signature-256", duplicate.get("x-hub-signature-256")!);
  await check(await fetch(post(body, duplicate)), 401, "invalid_signature");
  const encoding = signed(body);
  encoding.set("content-encoding", "gzip");
  await check(await fetch(post(body, encoding)), 415, "unsupported_media_type");
  const ping = '{"message":"€"}';
  const bytes = Buffer.from(ping);
  const split = bytes.indexOf(0xe2) + 1;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.subarray(0, split));
      controller.enqueue(bytes.subarray(split));
      controller.close();
    },
  });
  const request = postStream(stream, signed(ping, "ping"));
  await check(await fetch(request), 200, "ping");
  assert.equal(seen.size, 1);
  const failed = handler(async () => {
    throw new Error(credential);
  });
  await check(await failed(post(body)), 503, "temporarily_unavailable");
});

test("Vercel bounds streamed bodies even with absent or false length and cancels stalled reads", async () => {
  const fetch = handler(async () => assert.fail("unexpected_ingest"));
  const large = new Uint8Array(maxBodyBytes);
  for (const contentLength of [undefined, "1"]) {
    const headers = signed(body);
    if (contentLength) headers.set("content-length", contentLength);
    let canceled = false;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(large);
        controller.enqueue(Uint8Array.of(0));
      },
      cancel() {
        canceled = true;
      },
    });
    const request = postStream(stream, headers);
    await check(await fetch(request), 413, "body_too_large");
    assert.equal(canceled, true);
  }
  const headers = signed(body);
  headers.set("content-length", String(maxBodyBytes + 1));
  await check(await fetch(post(body, headers)), 413, "body_too_large");
  const exact = "{}" + " ".repeat(maxBodyBytes - 2);
  await check(await fetch(post(exact, signed(exact, "ping"))), 200, "ping");

  const broken = new ReadableStream({
    start(controller) {
      controller.error(new Error(credential));
    },
  });
  const bad = postStream(broken, signed(body));
  await check(await fetch(bad), 400, "invalid_payload");

  let canceled = false;
  const stall = new ReadableStream({
    cancel() {
      canceled = true;
      return new Promise<void>(() => {});
    },
  });
  const request = postStream(stall, signed(body));
  const timed = handler(async () => assert.fail("unexpected_ingest"), 30);
  await check(await timed(request), 408, "body_timeout");
  assert.equal(canceled, true);
});

test("hosted configuration pins the approved direct endpoint, database, role and verified TLS", async () => {
  const url = hostedUrl.href;
  const config = hostedReceiverDatabaseConfig(url, host);
  assert.equal(config.host, host);
  assert.equal(config.database, "devws_dev");
  assert.equal(config.user, "devws_webhook_receiver");
  assert.equal(config.sslnegotiation, "postgres");
  assert.deepEqual(config.ssl, { rejectUnauthorized: true, servername: host });
  assert.equal(config.port, 5432);
  const env = {
    VERCEL: "1",
    VERCEL_ENV: "production",
    GITHUB_WEBHOOK_DATABASE_URL: url,
    GITHUB_WEBHOOK_DATABASE_HOST: host,
    GITHUB_WEBHOOK_SECRET: secret.toString(),
  };
  const fetch = createVercelWebhookHandler(createHostedConfiguration(env));
  await check(await fetch(post("{}", signed("{}", "ping"))), 200, "ping");
  for (const change of [
    { VERCEL: undefined },
    { VERCEL_ENV: "preview" },
    { GITHUB_WEBHOOK_SECRET: "short" },
  ]) {
    const rejected = createVercelWebhookHandler(createHostedConfiguration({ ...env, ...change }));
    await check(await rejected(post("{}", signed("{}", "ping"))), 503, "temporarily_unavailable");
  }
  for (const [invalid, expected] of [
    [url, undefined],
    [url, "ep-other.us-east-2.aws.neon.tech"],
    [url.replace(host, "127.0.0.1"), "127.0.0.1"],
    [
      url.replace("ep-synthetic", "ep-synthetic-pooler"),
      host.replace("ep-synthetic", "ep-synthetic-pooler"),
    ],
    [url.replace("devws_webhook_receiver", "devws_app_runtime"), host],
    [url.replace("devws_webhook_receiver", "migration_owner"), host],
    [url.replace("/devws_dev", "/postgres"), host],
    [url.replace(host, `${host}:5433`), host],
    [url.replace("verify-full", "require"), host],
    [url.replace(credential, "%00"), host],
    [url.replace(credential, "endpoint%3Dother%3Bpassword"), host],
    [url + "&sslmode=verify-full", host],
    [url + "&options=unsafe", host],
    [url + "#", host],
  ] as const) {
    assert.throws(() => hostedReceiverDatabaseConfig(invalid, expected), {
      message: "invalid_receiver_database_configuration",
    });
  }
  assert.throws(() => receiverDatabaseConfig(url), {
    message: "invalid_receiver_database_configuration",
  });
});

test("sends HSTS on the Vercel HTTPS URL only", async (t) => {
  const saved = process.env.VERCEL_ENV;
  process.env.VERCEL_ENV = "production";
  t.after(() => {
    if (saved === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = saved;
  });
  const receive = handler(async () => "accepted");
  const headers = signed(body);
  headers.set("x-forwarded-proto", "https");
  for (const [url, hsts] of [
    [endpoint, "max-age=31536000"],
    [endpoint.replace("https:", "http:"), null],
  ] as const) {
    const response = await receive(new Request(url, { method: "POST", headers, body }));
    await check(response, 200, "accepted");
    assert.equal(response.headers.get("strict-transport-security"), hsts);
  }
});

const appEndpoint = "https://receiver.example/api/github/app-webhook";
const appSecret = randomBytes(32).toString("base64url");
const key = Buffer.from(appSecret);
const installation = { id: 22, app_id: 11, account: { id: 33 } };
function appPost(data: string, headers = signed(data, "installation", key)) {
  return new Request(appEndpoint, { method: "POST", headers, body: data });
}

test("requires complete independent App settings even for a ping or method error", async () => {
  const env = {
    VERCEL: "1",
    VERCEL_ENV: "production",
    GITHUB_WEBHOOK_DATABASE_URL: hostedUrl.href,
    GITHUB_WEBHOOK_DATABASE_HOST: host,
    GITHUB_APP_ID: "11",
    GITHUB_APP_WEBHOOK_SECRET: appSecret,
  };
  const ping = () => appPost("{}", signed("{}", "ping", key));
  const handle = createAppWebhookHandler(hostedAppRoute(env));
  await check(await handle(ping()), 200, "ping");
  await check(await handle(new Request(appEndpoint)), 405, "invalid_method");
  await check(await handle(new Request(appEndpoint + "?")), 404, "unknown_path");
  await check(await handle(post(body)), 404, "unknown_path");
  for (const change of [
    { VERCEL: undefined },
    { VERCEL_ENV: "preview" },
    { GITHUB_WEBHOOK_DATABASE_URL: undefined },
    { GITHUB_WEBHOOK_DATABASE_HOST: undefined },
    { GITHUB_APP_ID: undefined },
    { GITHUB_APP_ID: "01" },
    { GITHUB_APP_ID: "9007199254740992" },
    { GITHUB_APP_WEBHOOK_SECRET: undefined },
    { GITHUB_APP_WEBHOOK_SECRET: "short" },
    { GITHUB_WEBHOOK_SECRET: appSecret },
  ]) {
    const offline = createAppWebhookHandler(hostedAppRoute({ ...env, ...change }));
    await check(await offline(ping()), 404, "unknown_path");
    await check(await offline(new Request(appEndpoint)), 404, "unknown_path");
  }
});

test("separates signing keys and passes only signed identifiers to the access function", async () => {
  const seen: unknown[] = [];
  const handle = createAppWebhookHandler({
    secret: key,
    appId: "11",
    saveMerge: async () => assert.fail(),
    recheck: async (hint) => {
      seen.push(hint);
    },
  });
  const data = JSON.stringify({ installation, action: "deleted" }, null, 2);
  const headers = signed(data, "installation", key);
  await check(
    await handler(async () => "accepted")(post(body, signed(body, "pull_request", key))),
    401,
    "invalid_signature",
  );
  await check(await handle(appPost(data, signed(data, "installation"))), 401, "invalid_signature");
  await check(
    await handle(appPost(data, signed(data, "installation", randomBytes(32)))),
    401,
    "invalid_signature",
  );
  await check(await handle(appPost(data + " ", headers)), 401, "invalid_signature");
  const missing = new Headers(headers);
  missing.delete("x-hub-signature-256");
  await check(await handle(appPost(data, missing)), 401, "invalid_signature");
  await check(await handle(appPost("invalid", headers)), 401, "invalid_signature");
  await check(await handle(appPost("invalid")), 400, "invalid_payload");
  await check(await handle(appPost("x".repeat(maxBodyBytes + 1))), 413, "body_too_large");
  const send = (event: string, action: unknown, fields: object = {}) => {
    const json = JSON.stringify({ installation, action, ...fields });
    return handle(appPost(json, signed(json, event, key)));
  };

  for (const event of ["installation", "installation_repositories", "repository"])
    await check(await send(event, "unknown"), 200, "ignored");
  await check(await send("other", "deleted"), 200, "ignored");
  await check(await send("repository", "deleted", { repository }), 200, "ignored");
  await check(await send("installation", null), 200, "ignored");
  await check(
    await send("installation", "deleted", { installation: { id: 22, app_id: 12 } }),
    200,
    "ignored",
  );
  for (const value of [null, { id: 0 }, { id: "22" }, { id: 22, account: {} }])
    await check(
      await send("installation", "deleted", { installation: value }),
      400,
      "invalid_payload",
    );
  await check(
    await send("repository", "renamed", { repository: { id: 0 } }),
    400,
    "invalid_payload",
  );
  await check(await send("installation_repositories", "removed"), 400, "invalid_payload");
  await check(
    await send("installation_repositories", "removed", { repositories_removed: [repository, {}] }),
    400,
    "invalid_payload",
  );
  assert.deepEqual(seen, []);
  const scope = { appId: "11", installationId: "22", accountId: "33", repositoryIds: null };
  for (const action of ["created", "deleted", "suspend", "unsuspend", "new_permissions_accepted"]) {
    await check(await send("installation", action), 200, "recheck");
    assert.deepEqual(seen.pop(), scope);
  }
  for (const action of ["added", "removed"]) {
    await check(
      await send("installation_repositories", action, {
        ["repositories_" + action]: [{ id: 45 }, repository],
      }),
      200,
      "recheck",
    );
    assert.deepEqual(seen.pop(), { ...scope, repositoryIds: ["45", "44"] });
  }
  await check(
    await send("installation_repositories", "removed", { repositories_removed: [] }),
    200,
    "recheck",
  );
  assert.deepEqual(seen.pop(), scope);
  for (const action of [
    "renamed",
    "transferred",
    "privatized",
    "publicized",
    "archived",
    "unarchived",
  ]) {
    await check(
      await send("repository", action, { installation: { id: 22 }, repository }),
      200,
      "recheck",
    );
    assert.deepEqual(seen.pop(), { ...scope, repositoryIds: ["44"] });
  }
  await check(
    await send("installation", "suspend", { installation: { id: 22, account: null } }),
    200,
    "recheck",
  );
  assert.deepEqual(seen, [{ ...scope, accountId: null }]);
});

test("rejects an unexpected database answer without a merge marker", async (t) => {
  const db = fakeDatabase(t, [() => {}]);
  const handle = createAppWebhookHandler({
    secret: key,
    appId: "11",
    recheck: db.recheck,
    saveMerge: db.saveMerge,
  });
  await check(
    await handle(appPost(JSON.stringify({ action: "suspend", installation }))),
    503,
    "temporarily_unavailable",
  );
  assert.equal(db.query.mock.callCount(), 1);
});

test("authenticates App merges and checks the signed installation and repository", async () => {
  const seen: unknown[] = [];
  const handle = createAppWebhookHandler({
    secret: key,
    appId: "11",
    recheck: async () => assert.fail(),
    saveMerge: async (merge) => {
      seen.push(merge);
    },
  });
  const headers = signed(body, "pull_request", key);
  await check(await handle(appPost(body, signed(body))), 401, "invalid_signature");
  await check(await handle(appPost(body + " ", headers)), 401, "invalid_signature");
  const payload = JSON.parse(body);
  async function send(change: object, outcome = "ignored", status = 200) {
    const value = JSON.stringify({ ...payload, ...change });
    await check(await handle(appPost(value, signed(value, "pull_request", key))), status, outcome);
  }
  await send({ action: "opened" });
  await send({ pull_request: {} });
  await send({ pull_request: { ...payload.pull_request, merged: false } });
  await send({ installation: { ...installation, app_id: 12 } });
  await send({ installation: { ...installation, account: { id: 34 } } });
  await send({ installation: { ...installation, account: { id: "33" } } }, "invalid_payload", 400);
  await send({ number: 8 }, "invalid_payload", 400);
  await send({ repository: { ...repository, id: 45 } }, "invalid_payload", 400);
  await send({}, "processed");
  assert.deepEqual(seen, [
    {
      appId: "11",
      installationId: "22",
      repositoryId: "44",
      ownerId: "33",
      number: 7,
      mergedAt: "2026-02-01T10:11:12Z",
    },
  ]);
});

test("ends an App merge at the request deadline between workspace calls", async (t) => {
  const db = fakeDatabase(t, [() => {}], async () => {
    db.advance(requestTimeoutMs / 2);
    return { rows: [{ next_workspace: String(db.query.mock.callCount()), failed: false }] };
  });
  const handle = createAppWebhookHandler({
    secret: key,
    appId: "11",
    recheck: db.recheck,
    saveMerge: db.saveMerge,
  });
  await check(
    await handle(appPost(body, signed(body, "pull_request", key))),
    503,
    "temporarily_unavailable",
  );
  assert.equal(db.connect.mock.callCount(), 1);
  assert.equal(db.query.mock.callCount(), 2);
  assert.equal(db.release.mock.callCount(), 1);
});

test("rejects malformed App progress and a repeated position", async (t) => {
  const step = { next_workspace: "first", failed: false };
  const results: unknown[][] = [
    [],
    [step, step],
    [null],
    [{ next_workspace: null }],
    [{ failed: false, next_workspace: 2 }],
    [step],
    [step],
  ];
  const db = fakeDatabase(
    t,
    Array.from({ length: 6 }, () => () => {}),
    async () => ({ rows: results.shift()! }),
  );
  const handle = createAppWebhookHandler({
    secret: key,
    appId: "11",
    recheck: db.recheck,
    saveMerge: db.saveMerge,
  });
  for (let i = 0; i < 6; i++)
    await check(
      await handle(appPost(body, signed(body, "pull_request", key))),
      503,
      "temporarily_unavailable",
    );
  assert.equal(db.query.mock.callCount(), 7);
});
