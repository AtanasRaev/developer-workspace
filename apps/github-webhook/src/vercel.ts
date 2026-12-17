import { createReceiverDatabase, hostedReceiverDatabaseConfig } from "./database.ts";
import {
  defaultBodyTimeoutMs,
  maxBodyBytes,
  requestTimeoutMs,
  verifyWebhook,
  webhookStatuses,
  webhookHeaders,
  webhookResponse,
  type BodyResult,
  type Diagnostic,
  type Ingest,
} from "./receiver.ts";

const path = "/api/github/webhook";

async function readBody(body: ReadableStream<Uint8Array> | null, timeoutMs: number) {
  if (!body) return Buffer.alloc(0);
  const reader = body.getReader();
  const deadline = performance.now() + timeoutMs;
  let total = 0;
  let done = false;
  const buffer = Buffer.allocUnsafe(maxBodyBytes);
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function consume(): Promise<BodyResult> {
    try {
      while (true) {
        const part = await reader.read();
        if (performance.now() >= deadline) return "body_timeout";
        if (part.done) {
          done = true;
          return buffer.subarray(0, total);
        }
        if (part.value.byteLength > maxBodyBytes - total) return "body_too_large";
        buffer.set(part.value, total);
        total += part.value.byteLength;
      }
    } catch {
      return "invalid_payload";
    }
  }

  try {
    return await Promise.race([
      new Promise<"body_timeout">((resolve) => {
        timer = setTimeout(() => resolve("body_timeout"), timeoutMs);
      }),
      consume(),
    ]);
  } finally {
    clearTimeout(timer);
    // A stream source can delay cancellation. Do not extend the request deadline.
    if (!done) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function respond(outcome: Diagnostic, publicHttps: boolean) {
  return Response.json(webhookResponse(outcome), {
    status: webhookStatuses[outcome],
    headers: webhookHeaders(outcome, publicHttps),
  });
}

export function createVercelWebhookHandler(
  configuration: () => { secret: Buffer; ingest: Ingest },
  bodyTimeoutMs = defaultBodyTimeoutMs,
) {
  return async (request: Request): Promise<Response> => {
    const deadline = performance.now() + requestTimeoutMs;
    const url = new URL(request.url);
    // Vercel supplies the public URL on the Fetch Request.
    const publicHttps = process.env.VERCEL_ENV === "production" && url.protocol === "https:";
    const send = (outcome: Diagnostic) => respond(outcome, publicHttps);
    if (url.pathname !== path || url.href.includes("?")) return send("unknown_path");
    if (request.method !== "POST") return send("invalid_method");
    try {
      const { secret, ingest } = configuration();
      const outcome = await verifyWebhook(
        secret,
        ingest,
        (name) => request.headers.get(name) ?? undefined,
        () => readBody(request.body, bodyTimeoutMs),
        deadline,
      );
      return send(outcome);
    } catch {
      // Only a fixed response leaves the receiver, including for configuration and database errors.
      return send("temporarily_unavailable");
    }
  };
}

export function createHostedConfiguration(env: NodeJS.ProcessEnv) {
  let configuration: { secret: Buffer; ingest: Ingest } | undefined;
  return () => {
    if (configuration) return configuration;
    const secret = env.GITHUB_WEBHOOK_SECRET;
    if (
      env.VERCEL !== "1" ||
      env.VERCEL_ENV !== "production" ||
      !secret ||
      !/^[A-Za-z0-9_-]{43,128}$/.test(secret)
    ) {
      throw new Error("invalid_receiver_configuration");
    }
    const db = createReceiverDatabase(
      hostedReceiverDatabaseConfig(
        env.GITHUB_WEBHOOK_DATABASE_URL,
        env.GITHUB_WEBHOOK_DATABASE_HOST,
      ),
      "devws_webhook",
    );
    configuration = { secret: Buffer.from(secret), ingest: db.ingest };
    return configuration;
  };
}
