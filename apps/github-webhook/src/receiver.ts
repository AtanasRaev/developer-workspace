import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export const webhookPath = "/github/webhook";
export const appWebhookPath = "/github/app-webhook";
export const maxBodyBytes = 1024 * 1024;
export const defaultBodyTimeoutMs = 2_500;
export const requestTimeoutMs = 6_250;
const maxHeaderBytes = 8 * 1024;

export type MergeDelivery = {
  deliveryId: string;
  digest: string;
  installationId: string;
  repositoryId: string;
  ownerId: string;
  number: number;
  mergedAt: string;
};

export type IngestResult = "accepted" | "duplicate" | "conflict" | "ignored";

export const webhookStatuses = {
  accepted: 200,
  processed: 200,
  recheck: 200,
  duplicate: 200,
  ignored: 200,
  ping: 200,
  invalid_payload: 400,
  invalid_signature: 401,
  unknown_path: 404,
  invalid_method: 405,
  body_timeout: 408,
  conflict: 409,
  body_too_large: 413,
  unsupported_media_type: 415,
  temporarily_unavailable: 503,
} as const;

export type Diagnostic = keyof typeof webhookStatuses;
export type BodyResult = Buffer | "invalid_payload" | "body_timeout" | "body_too_large";
export type Ingest = (delivery: MergeDelivery, deadline: number) => Promise<IngestResult>;

export function webhookResponse(outcome: Diagnostic) {
  return outcome === "accepted" ? { outcome, marker: "pending" } : { outcome };
}

export function webhookHeaders(outcome: Diagnostic, publicHttps: boolean): Record<string, string> {
  return {
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "Content-Security-Policy":
      "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cross-Origin-Opener-Policy": "same-origin",
    ...(publicHttps ? { "Strict-Transport-Security": "max-age=31536000" } : {}),
    ...(outcome === "invalid_method" ? { Allow: "POST" } : {}),
  };
}

function send(response: ServerResponse, outcome: Diagnostic, publicHttps: boolean) {
  response.writeHead(webhookStatuses[outcome], {
    ...webhookHeaders(outcome, publicHttps),
    Connection: "close",
  });
  response.end(JSON.stringify(webhookResponse(outcome)));
}

function readBody(request: IncomingMessage, timeoutMs: number) {
  return new Promise<BodyResult>((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    const timeout = setTimeout(() => finish("body_timeout"), timeoutMs);

    function finish(result: BodyResult) {
      clearTimeout(timeout);
      request.pause();
      request.off("data", onData);
      request.off("end", onEnd);
      request.off("close", onClose);
      resolve(result);
    }

    function onData(chunk: Buffer) {
      total += chunk.byteLength;
      if (total > maxBodyBytes) return finish("body_too_large");
      chunks.push(chunk);
    }

    function onEnd() {
      finish(Buffer.concat(chunks, total));
    }

    function onClose() {
      finish("invalid_payload");
    }

    request.on("data", onData);
    request.once("end", onEnd);
    request.once("close", onClose);
  });
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function mergedInstant(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value) ||
    value.startsWith("0000-")
  ) {
    return false;
  }
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString() === `${value.slice(0, -1)}.000Z`;
}

export type AccessHint = {
  appId: string;
  installationId: string;
  accountId: string | null;
  repositoryIds: string[] | null;
};
export type Recheck = (hint: AccessHint, deadline: number) => Promise<void>;
export type PilotRoute = { secret: Buffer; ingest: Ingest };
export type AppMerge = Omit<MergeDelivery, "digest" | "deliveryId"> & { appId: string };
export type SaveMerge = (merge: AppMerge, deadline: number) => Promise<void>;
type AppDatabase = { recheck: Recheck; saveMerge: SaveMerge };
export type AppRoute = { secret: Buffer; appId: string } & AppDatabase;

export function appRoute(
  env: NodeJS.ProcessEnv,
  { recheck, saveMerge }: AppDatabase,
): AppRoute | undefined {
  const { GITHUB_APP_ID: appId = "", GITHUB_APP_WEBHOOK_SECRET: secret = "" } = env;
  if (
    !/^[1-9][0-9]{0,15}$/.test(appId) ||
    !positiveInteger(Number(appId)) ||
    !/^[A-Za-z0-9_-]{43,128}$/.test(secret) ||
    secret === env.GITHUB_WEBHOOK_SECRET
  )
    return undefined;
  return { secret: Buffer.from(secret), appId, recheck, saveMerge };
}

function wrongApp(installation: Record<string, unknown>, appId: string) {
  return installation.app_id !== undefined && installation.app_id !== Number(appId);
}

function readAccess(payload: Record<string, unknown>, event: string, appId: string) {
  const { action } = payload;
  if (typeof action !== "string") return "ignored";
  let repositoryIds: string[] | null = null;
  const installation = record(payload.installation);
  let account = installation?.account;
  switch (event) {
    case "installation":
      if (
        !["created", "deleted", "suspend", "unsuspend", "new_permissions_accepted"].includes(action)
      )
        return "ignored";
      break;
    case "installation_repositories": {
      if (action !== "added" && action !== "removed") return "ignored";
      const changed = payload["repositories_" + action];
      if (!Array.isArray(changed)) return "invalid_payload";
      // A selection change can remove access with an empty list.
      if (changed.length) {
        const ids = changed.map((entry) => record(entry)?.id);
        if (!ids.every(positiveInteger)) return "invalid_payload";
        repositoryIds = ids.map(String);
      }
      break;
    }
    case "repository": {
      if (
        !["renamed", "transferred", "privatized", "publicized", "archived", "unarchived"].includes(
          action,
        )
      )
        return "ignored";
      const repository = record(payload.repository);
      if (!positiveInteger(repository?.id)) return "invalid_payload";
      repositoryIds = [String(repository.id)];
      account ??= repository.owner;
      break;
    }
    default:
      return "ignored";
  }
  if (!positiveInteger(installation?.id)) return "invalid_payload";
  if (wrongApp(installation, appId)) return "ignored";
  const accountId = record(account)?.id;
  if (account != null && !positiveInteger(accountId)) return "invalid_payload";
  return {
    appId,
    installationId: String(installation.id),
    accountId: account == null ? null : String(accountId),
    repositoryIds,
  } satisfies AccessHint;
}

function readMerge(payload: Record<string, unknown>, event: string, appId?: string) {
  if (event !== "pull_request" || payload.action !== "closed") return "ignored";

  const pr = record(payload.pull_request);
  if (!pr || typeof pr.merged !== "boolean") return appId ? "ignored" : "invalid_payload";
  if (!pr.merged) return "ignored";

  const installation = record(payload.installation);
  const repository = record(payload.repository);
  const repositoryId = repository?.id;
  const ownerId = record(repository?.owner)?.id;
  const baseRepo = record(record(pr.base)?.repo);
  const number = payload.number;
  if (
    pr.state !== "closed" ||
    !positiveInteger(installation?.id) ||
    !positiveInteger(repositoryId) ||
    !positiveInteger(ownerId) ||
    baseRepo?.id !== repositoryId ||
    record(baseRepo?.owner)?.id !== ownerId ||
    !positiveInteger(number) ||
    pr.number !== number ||
    !mergedInstant(pr.merged_at)
  ) {
    return "invalid_payload";
  }
  if (appId) {
    if (wrongApp(installation, appId)) return "ignored";
    if (installation.account != null) {
      const account = record(installation.account)?.id;
      if (!positiveInteger(account)) return "invalid_payload";
      if (account !== ownerId) return "ignored";
    }
  }
  return {
    installationId: String(installation.id),
    repositoryId: String(repositoryId),
    ownerId: String(ownerId),
    number,
    mergedAt: pr.merged_at,
  };
}

export async function verifyWebhook(
  route: PilotRoute | AppRoute,
  getHeader: (name: string) => string | undefined,
  read: () => Promise<BodyResult>,
  deadline: number,
): Promise<Diagnostic> {
  const contentType = getHeader("content-type");
  if (
    !contentType ||
    !/^application\/json(?:\s*;\s*charset=(?:utf-8|"utf-8"))?$/i.test(contentType) ||
    getHeader("content-encoding") !== undefined
  ) {
    return "unsupported_media_type";
  }
  const length = getHeader("content-length");
  if (length !== undefined) {
    if (!/^\d+$/.test(length)) return "invalid_payload";
    if (Number(length) > maxBodyBytes) return "body_too_large";
  }
  const signature = getHeader("x-hub-signature-256");
  if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) return "invalid_signature";
  const body = await read();
  if (!Buffer.isBuffer(body)) return body;
  const expected = createHmac("sha256", route.secret).update(body).digest();
  if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), "hex"))) {
    return "invalid_signature";
  }
  // GitHub signs the body only. Derive the scope and merge identity from the signed body.
  const event = getHeader("x-github-event");
  const deliveryId = getHeader("x-github-delivery");
  if (
    !event ||
    !/^[a-z][a-z0-9_]{0,49}$/.test(event) ||
    !deliveryId ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(deliveryId)
  ) {
    return "invalid_payload";
  }
  let payload: Record<string, unknown> | undefined;
  try {
    payload = record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body)));
  } catch {
    return "invalid_payload";
  }
  if (!payload) return "invalid_payload";
  if (event === "ping") return "ping";
  const app = "saveMerge" in route;
  if (app && event !== "pull_request") {
    const hint = readAccess(payload, event, route.appId);
    if (typeof hint === "string") return hint;
    await route.recheck(hint, deadline);
    return "recheck";
  }
  const merge = readMerge(payload, event, app ? route.appId : undefined);
  if (typeof merge === "string") return merge;
  if (app) {
    await route.saveMerge({ ...merge, appId: route.appId }, deadline);
    return "processed";
  }
  const outcome = await route.ingest(
    {
      ...merge,
      deliveryId: deliveryId.toLowerCase(),
      digest: createHash("sha256").update(body).digest("hex"),
    },
    deadline,
  );
  if (
    outcome === "accepted" ||
    outcome === "duplicate" ||
    outcome === "conflict" ||
    outcome === "ignored"
  ) {
    return outcome;
  }
  return "temporarily_unavailable";
}

export function createWebhookServer({
  secret,
  ingest,
  app,
  bodyTimeoutMs = defaultBodyTimeoutMs,
  trustProxy = false,
}: {
  secret: Buffer | undefined;
  ingest: Ingest;
  app?: AppRoute;
  bodyTimeoutMs?: number;
  trustProxy?: boolean;
}) {
  async function handle(request: IncomingMessage, respond: (outcome: Diagnostic) => void) {
    const deadline = performance.now() + requestTimeoutMs;
    const route =
      request.url === webhookPath && secret
        ? { secret, ingest }
        : request.url === appWebhookPath
          ? app
          : undefined;
    if (!route) return respond("unknown_path");
    if (request.method !== "POST") return respond("invalid_method");
    const outcome = await verifyWebhook(
      route,
      (name) => {
        const values = request.headersDistinct[name];
        return values !== undefined && values.length !== 1 ? "" : values?.[0];
      },
      () => readBody(request, bodyTimeoutMs),
      deadline,
    );
    respond(outcome);
  }

  return createServer(
    {
      headersTimeout: 2_500,
      requestTimeout: 5_000,
      connectionsCheckingInterval: 250,
      maxHeaderSize: maxHeaderBytes,
      keepAliveTimeout: 1_000,
    },
    (request, response) => {
      request.on("error", () => {
        // Socket failures are connection failures. They have no safe request diagnostic.
      });
      const scheme = request.headersDistinct["x-forwarded-proto"];
      const publicHttps =
        process.env.NODE_ENV === "production" &&
        trustProxy &&
        scheme?.length === 1 &&
        scheme[0] === "https";
      const respond = (outcome: Diagnostic) => send(response, outcome, publicHttps);
      void handle(request, respond).catch(() => {
        if (!response.headersSent && !response.destroyed) respond("temporarily_unavailable");
      });
    },
  );
}
