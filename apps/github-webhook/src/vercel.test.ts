import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { test, type TestContext } from "node:test";
import pg, { type PoolClient } from "pg";
import deployedRoute from "../api/github/webhook.ts";
import {
  createReceiverDatabase,
  hostedReceiverDatabaseConfig,
  receiverDatabaseConfig,
} from "./database.ts";
import { maxBodyBytes, type Ingest } from "./receiver.ts";
import { createHostedConfiguration, createVercelWebhookHandler } from "./vercel.ts";

const endpoint = "https://receiver.example/api/github/webhook";
const host = "ep-synthetic.us-east-2.aws.neon.tech";
const credential = "synthetic-password";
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

function signed(data: string, event = "pull_request") {
  return new Headers({
    "content-type": "application/json",
    "x-github-delivery": randomUUID(),
    "x-github-event": event,
    "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(data).digest("hex")}`,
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

function fakeDatabase(
  t: TestContext,
  attempts: ((timeoutMs: number) => void | Promise<void>)[],
  runQuery = async () => ({ rows: [{ outcome: "accepted" }] }),
) {
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const query = t.mock.fn(runQuery);
  const release = t.mock.fn<(destroy?: boolean) => void>();
  const client = Object.assign(new EventEmitter(), { query, release });
  let nextAttempt = 0;
  const connect = t.mock.method(pg.Pool.prototype, "connect", async function (this: pg.Pool) {
    const attempt = attempts[nextAttempt++];
    assert.ok(attempt, "unexpected connection attempt");
    await attempt(this.options.connectionTimeoutMillis!);
    return client as unknown as PoolClient;
  });
  const config = hostedReceiverDatabaseConfig(
    `postgresql://devws_webhook_receiver:${credential}@${host}/devws_dev?sslmode=verify-full`,
    host,
  );
  const database = createReceiverDatabase(config, "devws_webhook");
  t.after(() => database.end());
  return {
    fetch: handler(database.ingest),
    connect,
    query,
    release,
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
      throw new Error("synthetic connection failure");
    },
  ]);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      db.advance(500);
      controller.enqueue(Buffer.from(body));
      controller.close();
    },
  });
  await check(await db.fetch(postStream(stream, signed(body))), 503, "temporarily_unavailable");
  assert.equal(db.connect.mock.callCount(), 1);
  assert.equal(db.query.mock.callCount(), 0);
});

test("returns 503 and discards the connection after a query failure without retrying", async (t) => {
  const db = fakeDatabase(t, [() => {}], async () => {
    throw new Error("synthetic query failure");
  });
  await check(await db.fetch(post(body)), 503, "temporarily_unavailable");
  assert.equal(db.connect.mock.callCount(), 1);
  assert.equal(db.query.mock.callCount(), 1);
  assert.deepEqual(db.release.mock.calls[0]?.arguments, [true]);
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
  const url = `postgresql://devws_webhook_receiver:${credential}@${host}/devws_dev?sslmode=verify-full`;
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
