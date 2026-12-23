import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { request, type OutgoingHttpHeaders } from "node:http";
import { test, type TestContext } from "node:test";
import { receiverDatabaseConfig } from "./database.ts";
import {
  createWebhookServer,
  appWebhookPath,
  type AppRoute,
  maxBodyBytes,
  webhookPath,
  type IngestResult,
  type MergeDelivery,
} from "./receiver.ts";

const secret = Buffer.from("synthetic-secret-never-returned-by-the-receiver");
const repository = { id: 432, owner: { id: 987 } };
const mergedAt = "2026-12-07T10:00:00Z";
const payload = {
  action: "closed",
  installation: { id: 123 },
  repository,
  number: 17,
  pull_request: {
    number: 17,
    state: "closed",
    merged: true,
    merged_at: mergedAt,
    base: { repo: repository },
    body: "synthetic private pull request content",
  },
};

function signed(body: string | Buffer, event = "pull_request") {
  return {
    "content-type": "application/json",
    "x-github-delivery": randomUUID(),
    "x-github-event": event,
    "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`,
  };
}

async function start(
  t: TestContext,
  ingest: (delivery: MergeDelivery) => Promise<IngestResult>,
  bodyTimeoutMs?: number,
  trustProxy?: boolean,
  app?: AppRoute,
) {
  const server = createWebhookServer({ secret, ingest, bodyTimeoutMs, trustProxy, app });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}${webhookPath}`;
}

async function post(url: string, body: string, headers: Record<string, string> = signed(body)) {
  const response = await fetch(url, { method: "POST", headers, body });
  const data = (await response.json()) as { outcome: string };
  assert.deepEqual(
    data,
    data.outcome === "accepted"
      ? { outcome: "accepted", marker: "pending" }
      : { outcome: data.outcome },
  );
  return { status: response.status, outcome: data.outcome };
}

function streamed(
  url: string,
  headers: OutgoingHttpHeaders,
  write: (req: ReturnType<typeof request>) => void,
) {
  return new Promise<{ status: number | undefined; outcome: string }>((resolve, reject) => {
    const req = request(url, { method: "POST", headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (part: string) => (text += part));
      res.on("end", () => {
        req.destroy();
        resolve({ status: res.statusCode, outcome: JSON.parse(text).outcome });
      });
      res.on("error", reject);
    });
    req.setTimeout(3_000, () => req.destroy(new Error("test_timeout")));
    req.on("error", reject);
    write(req);
  });
}

test("verifies original bytes and passes only the signed merge scope and metadata to ingest", async (t) => {
  const deliveries: MergeDelivery[] = [];
  const url = await start(t, async (delivery) => {
    deliveries.push(delivery);
    return "accepted";
  });
  const body = JSON.stringify(payload, null, 2);
  const headers = signed(body);
  assert.deepEqual(await post(url, body, headers), { status: 200, outcome: "accepted" });
  assert.deepEqual(deliveries, [
    {
      deliveryId: headers["x-github-delivery"],
      digest: createHash("sha256").update(body).digest("hex"),
      installationId: "123",
      repositoryId: "432",
      ownerId: "987",
      number: 17,
      mergedAt,
    },
  ]);
  assert.deepEqual(await post(url, `${body} `, headers), {
    status: 401,
    outcome: "invalid_signature",
  });
  const changedHeaders = signed(body);
  assert.deepEqual(await post(url, body, changedHeaders), { status: 200, outcome: "accepted" });
  assert.notEqual(deliveries[0]!.deliveryId, deliveries[1]!.deliveryId);
  assert.equal(deliveries[0]!.digest, deliveries[1]!.digest);
});

test("accepts a signed ping and ignores unsupported events or actions without ingest", async (t) => {
  const url = await start(t, async () => assert.fail("unexpected_ingest"));
  const ping = JSON.stringify({ zen: "Synthetic ping." });
  assert.deepEqual(await post(url, ping, signed(ping, "ping")), { status: 200, outcome: "ping" });
  for (const [body, event] of [
    [JSON.stringify(payload), "installation"],
    [JSON.stringify({ ...payload, action: "opened" }), "pull_request"],
    [
      JSON.stringify({ ...payload, pull_request: { ...payload.pull_request, merged: false } }),
      "pull_request",
    ],
  ] as const) {
    assert.deepEqual(await post(url, body, signed(body, event)), {
      status: 200,
      outcome: "ignored",
    });
  }
});

test("rejects malformed, tampered, and ambiguous requests before ingest", async (t) => {
  const url = await start(t, async () => assert.fail("unexpected_ingest"));
  const body = JSON.stringify(payload);
  const headers = signed(body);
  for (const invalid of [
    "not-json",
    JSON.stringify({ ...payload, pull_request: {} }),
    JSON.stringify({ ...payload, installation: { id: Number.MAX_SAFE_INTEGER + 1 } }),
    JSON.stringify({ ...payload, number: 19 }),
    JSON.stringify({
      ...payload,
      pull_request: { ...payload.pull_request, merged_at: "2026-02-31T10:00:00Z" },
    }),
    JSON.stringify({
      ...payload,
      pull_request: { ...payload.pull_request, merged_at: "0000-01-01T10:00:00Z" },
    }),
    JSON.stringify({ ...payload, repository: { ...repository, id: 433 } }),
    JSON.stringify({ ...payload, repository: { ...repository, owner: { id: 2 } } }),
  ]) {
    assert.deepEqual(await post(url, invalid), { status: 400, outcome: "invalid_payload" });
  }
  assert.deepEqual(await post(url, "not-json", signed(body)), {
    status: 401,
    outcome: "invalid_signature",
  });
  assert.deepEqual(await post(url, body, { ...headers, "x-github-delivery": "untrusted" }), {
    status: 400,
    outcome: "invalid_payload",
  });
  assert.deepEqual(await post(url, body, { ...headers, "content-encoding": "gzip" }), {
    status: 415,
    outcome: "unsupported_media_type",
  });
  const signature = headers["x-hub-signature-256"];
  assert.deepEqual(
    await streamed(url, { ...headers, "x-hub-signature-256": [signature, signature] }, (req) =>
      req.end(body),
    ),
    { status: 401, outcome: "invalid_signature" },
  );
  const badUtf8 = Buffer.of(0xff);
  assert.deepEqual(await streamed(url, signed(badUtf8), (req) => req.end(badUtf8)), {
    status: 400,
    outcome: "invalid_payload",
  });
});

test("rejects large and slow bodies without waiting for receipt storage", async (t) => {
  const url = await start(t, async () => assert.fail("unexpected_ingest"), 100);
  const tooLarge = "x".repeat(maxBodyBytes + 1);
  assert.deepEqual(await post(url, tooLarge), { status: 413, outcome: "body_too_large" });
  assert.deepEqual(
    await streamed(url, { ...signed(tooLarge), "transfer-encoding": "chunked" }, (req) => {
      req.write(tooLarge.slice(0, 100));
      req.end(tooLarge.slice(100));
    }),
    { status: 413, outcome: "body_too_large" },
  );
  assert.deepEqual(
    await streamed(url, signed(" "), (req) => {
      req.write(" ");
    }),
    { status: 408, outcome: "body_timeout" },
  );
});

test("exposes only the exact POST route and reports fixed retry and conflict outcomes", async (t) => {
  let calls = 0;
  const url = await start(t, async () => {
    calls++;
    if (calls === 1) throw new Error(secret.toString());
    if (calls === 2) return "duplicate";
    return "conflict";
  });
  assert.equal((await fetch(url)).status, 405);
  assert.equal((await fetch(`${url}/example`)).status, 404);
  assert.equal((await fetch(`${url}?key=secret`)).status, 404);
  const body = JSON.stringify(payload);
  const headers = signed(body);
  assert.deepEqual(await post(url, body, headers), {
    status: 503,
    outcome: "temporarily_unavailable",
  });
  assert.deepEqual(await post(url, body, headers), { status: 200, outcome: "duplicate" });
  assert.deepEqual(await post(url, body, headers), { status: 409, outcome: "conflict" });
});

test("database config rejects remote or non-test targets and masks bad config input", () => {
  const url = new URL("postgresql://receiver@127.0.0.1:5532");
  url.password = randomBytes(24).toString("hex");
  const host = url.href;
  for (const raw of [
    "synthetic-secret",
    `${host}/development`,
    `${host}/receiver_test?options=unsafe`,
    `${host}/receiver_test?sslmode=verify-full`,
    `${host.replace("127.0.0.1", "192.0.2.1")}/receiver_test`,
  ]) {
    assert.throws(() => receiverDatabaseConfig(raw), {
      message: "invalid_receiver_database_configuration",
    });
  }
  const config = receiverDatabaseConfig(`${host}/receiver_test?sslmode=disable`);
  assert.equal(config.database, "receiver_test");
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 5532);
  assert.equal(config.ssl, false);
  assert.ok(config.statement_timeout && config.statement_timeout < config.query_timeout!);
});

test("returns the web security headers on receiver responses", async (t) => {
  const url = await start(t, async () => "accepted");
  const response = await fetch(url);
  assert.equal(response.status, 405);
  assert.match(response.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
  assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
  assert.equal(
    response.headers.get("permissions-policy"),
    "camera=(), microphone=(), geolocation=()",
  );
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("cross-origin-opener-policy"), "same-origin");
});

test("sends HSTS only when the configured proxy reports HTTPS", async (t) => {
  const saved = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  t.after(() => {
    if (saved === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = saved;
  });
  const ingest = async () => "accepted" as const;
  const direct = await start(t, ingest);
  const proxied = await start(t, ingest, undefined, true);
  for (const [url, scheme, hsts] of [
    [direct, "https", null],
    [proxied, "http", null],
    [proxied, "https, http", null],
    [proxied, "https", "max-age=31536000"],
  ] as const) {
    const response = await fetch(url, { headers: { "x-forwarded-proto": scheme } });
    assert.equal(response.status, 405);
    assert.equal(response.headers.get("strict-transport-security"), hsts);
    await response.body?.cancel();
  }
});

test("binds the local App secret to its exact path", async (t) => {
  const key = randomBytes(32);
  const ingest = async () => "accepted" as const;
  const pilot = await start(t, ingest, undefined, false, {
    secret: key,
    appId: "11",
    recheck: async () => {},
    saveMerge: async () => assert.fail(),
  });
  const app = new URL(appWebhookPath, pilot).href;
  const body = JSON.stringify(payload);
  const headers = {
    ...signed(body, "installation"),
    "x-hub-signature-256": "sha256=" + createHmac("sha256", key).update(body).digest("hex"),
  };
  assert.equal((await post(app, body, headers)).outcome, "ignored");
  assert.equal((await post(app, body)).status, 401);
  assert.equal((await post(pilot, body, headers)).status, 401);
  assert.equal((await post(app + "?x", body, headers)).status, 404);
  assert.equal(
    (await post(new URL(appWebhookPath, await start(t, ingest)).href, body, headers)).status,
    404,
  );
});

test("main stops with a fixed message for incomplete route settings", () => {
  const database = new URL("postgresql://test@127.0.0.1/receiver_test");
  database.password = randomBytes(24).toString("hex");
  const pilot = { GITHUB_WEBHOOK_SECRET: secret.toString() };
  for (const settings of [
    {},
    { ...pilot, GITHUB_APP_ID: "11" },
    { ...pilot, GITHUB_APP_WEBHOOK_SECRET: "" },
    { ...pilot, GITHUB_APP_ID: "11", GITHUB_APP_WEBHOOK_SECRET: secret.toString() },
  ]) {
    const result = spawnSync(process.execPath, ["src/main.ts"], {
      encoding: "utf8",
      timeout: 3000,
      env: {
        GITHUB_WEBHOOK_DATABASE_URL: database.href,
        ...settings,
      },
    });
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "invalid_configuration\n");
  }
});
