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
  appRoute,
  appWebhookPath,
  type AppRoute,
  type PilotRoute,
} from "./receiver.ts";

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
  configuration: () => PilotRoute,
  bodyTimeoutMs = defaultBodyTimeoutMs,
) {
  return handler("/api/github/webhook", configuration, bodyTimeoutMs);
}

export function createAppWebhookHandler(configuration: AppRoute | undefined) {
  return handler("/api" + appWebhookPath, configuration, defaultBodyTimeoutMs);
}

function handler(
  path: string,
  configuration: (() => PilotRoute) | AppRoute | undefined,
  bodyTimeoutMs: number,
) {
  return async (request: Request): Promise<Response> => {
    const deadline = performance.now() + requestTimeoutMs;
    const url = new URL(request.url);
    // Vercel supplies the public URL on the Fetch Request.
    const publicHttps = process.env.VERCEL_ENV === "production" && url.protocol === "https:";
    const send = (outcome: Diagnostic) => respond(outcome, publicHttps);
    if (url.pathname !== path || url.href.includes("?")) return send("unknown_path");
    if (!configuration) return send("unknown_path");
    if (request.method !== "POST") return send("invalid_method");
    try {
      const route = typeof configuration === "function" ? configuration() : configuration;
      const outcome = await verifyWebhook(
        route,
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

function hostedDatabase(env: NodeJS.ProcessEnv) {
  if (env.VERCEL !== "1" || env.VERCEL_ENV !== "production")
    throw new Error("invalid_receiver_configuration");
  return createReceiverDatabase(
    hostedReceiverDatabaseConfig(env.GITHUB_WEBHOOK_DATABASE_URL, env.GITHUB_WEBHOOK_DATABASE_HOST),
    "devws_webhook",
  );
}

export function createHostedConfiguration(env: NodeJS.ProcessEnv) {
  let configuration: PilotRoute | undefined;
  return () => {
    if (configuration) return configuration;
    const secret = env.GITHUB_WEBHOOK_SECRET;
    if (!secret || !/^[A-Za-z0-9_-]{43,128}$/.test(secret))
      throw new Error("invalid_receiver_configuration");
    configuration = { secret: Buffer.from(secret), ingest: hostedDatabase(env).ingest };
    return configuration;
  };
}

export function hostedAppRoute(env: NodeJS.ProcessEnv) {
  try {
    return appRoute(env, hostedDatabase(env).recheck);
  } catch {
    return undefined;
  }
}
