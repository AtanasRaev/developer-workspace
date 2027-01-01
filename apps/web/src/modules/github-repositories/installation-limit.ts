import "server-only";
import { z } from "zod";
import { getDb } from "@/lib/db";
import { request, readJson, retryAfterDeadline } from "./provider";

export class Paused extends Error {}
export class ProviderLimit extends Error {
  // The GraphQL hourly limit does not pause the installation.
  constructor(
    readonly status: number,
    readonly shared = true,
  ) {
    super();
  }
}

// A single ID identifies a verified user. A pair identifies an App installation.
// Exclude the upsert key from cleanup so the statement changes each row once.
async function pause(key: string, headers: Headers) {
  const now = Date.now();
  const reset =
    headers.get("x-ratelimit-remaining") === "0"
      ? Number(headers.get("x-ratelimit-reset")) * 1000
      : 0;
  const retry = retryAfterDeadline(headers.get("retry-after"), now);
  const until = Math.max(retry, Number.isSafeInteger(reset) ? reset : 0);
  const fallback = until <= now;
  const delay = fallback ? 60_000 : Math.min(3600_000, until - now);
  await getDb().$executeRaw`
    WITH expired AS (
      DELETE FROM "GitHubPause" WHERE key IN (
        SELECT key FROM "GitHubPause"
        WHERE deadline < statement_timestamp() - interval '1 hour' AND key <> ${key}
        ORDER BY deadline LIMIT 100 FOR UPDATE SKIP LOCKED
      )
    )
    INSERT INTO "GitHubPause" AS prior (key, deadline, count)
    VALUES (${key}, statement_timestamp() + ${delay} * interval '1 millisecond', ${fallback ? 1 : 0})
    ON CONFLICT (key) DO UPDATE SET (deadline, count) = (
      SELECT greatest(prior.deadline, excluded.deadline +
               (least(3600, 60 << greatest(0, next_count - 1)) - 60) * interval '1 second'),
             next_count
      FROM (SELECT CASE
        WHEN excluded.count = 0 THEN 0
        WHEN prior.deadline > statement_timestamp() THEN prior.count
        WHEN prior.deadline >= statement_timestamp() - interval '1 hour' THEN least(7, prior.count + 1)
        ELSE 1 END AS next_count) AS backoff
    )`;
}

export function limitedRequest(
  key: string,
  beforeData?: () => Promise<void>,
  activity?: ActivityBudget,
) {
  return async (...args: Parameters<typeof request>) => {
    // The data gate includes the pause in its authorization statement.
    if (beforeData) await beforeData();
    else if (args[3] !== "DELETE") {
      const [paused] = await getDb().$queryRaw<unknown[]>`
        SELECT 1 FROM "GitHubPause" WHERE key = ${key} AND deadline > statement_timestamp()`;
      if (paused) throw new Paused();
      if (activity) await activity.requireCapacity(key);
    }
    const response = await request(...args);
    const { headers, status } = response;
    if (status !== 429 && status !== 403 && status !== 503) return response;
    if (
      status !== 429 &&
      !headers.has("retry-after") &&
      headers.get("x-ratelimit-remaining") !== "0"
    ) {
      if (status !== 403) return response;
      // GitHub can report a secondary limit in the message alone. Consume
      // the bounded body once and retain the evidence for G2 denials.
      const body = await readJson(response).catch(() => null);
      const message = body && typeof body === "object" && "message" in body ? body.message : null;
      if (typeof message !== "string" || !/rate limit|abuse detection/i.test(message))
        return Response.json(body, { status });
    } else {
      await response.body?.cancel().catch(() => undefined);
    }
    await pause(key, headers);
    throw new ProviderLimit(status);
  };
}

// GitHubPause permits only numeric user IDs and App/installation pairs.
// A separate RateLimit key holds the GraphQL reset in epoch milliseconds.
export async function graphqlBudgetUsed(key: string) {
  const budget = "github|graphql|" + key;
  const [paused] = await getDb().$queryRaw<unknown[]>`
    SELECT 1 FROM "RateLimit" WHERE key=${budget}
      AND "lastRequest" > extract(epoch FROM statement_timestamp())*1000`;
  return !!paused;
}

export async function graphqlRequest(key: string, send: () => Promise<Response>) {
  const response = await send();
  const { headers, status } = response;
  const value = await readJson(response, 512 * 1024).catch(() => null);
  const primary =
    headers.get("x-ratelimit-resource") === "graphql" &&
    headers.get("x-ratelimit-remaining") === "0";
  const messages = z
    .object({
      message: z.string().optional(),
      errors: z.array(z.object({ message: z.string() })).optional(),
    })
    .safeParse(value).data;
  const secondary = [
    messages?.message,
    ...(messages?.errors ?? []).map((error) => error.message),
  ].some((message) => message && /secondary rate limit|abuse detection/i.test(message));
  if (primary) {
    const budget = "github|graphql|" + key;
    const reset = Number(headers.get("x-ratelimit-reset")) * 1000;
    const now = Date.now();
    const deadline =
      Number.isSafeInteger(reset) && reset > now ? Math.min(reset, now + 3600000) : now + 60000;
    await getDb().$executeRaw`
      INSERT INTO "RateLimit" (id,key,count,"lastRequest")
      VALUES (gen_random_uuid(),${budget},1,${deadline})
      ON CONFLICT (key) DO UPDATE SET "lastRequest"=greatest("RateLimit"."lastRequest",excluded."lastRequest")`;
  }
  if (headers.has("retry-after") || secondary || (status === 429 && !primary)) {
    // The GraphQL reset must not extend an installation-wide pause.
    const shared = new Headers(headers);
    shared.delete("x-ratelimit-reset");
    await pause(key, shared);
    throw new ProviderLimit(status);
  }
  if (primary && (status !== 200 || messages?.errors)) throw new ProviderLimit(status, false);
  if (status !== 200) throw new Error("GitHub request failed");
  return value;
}

// Reserve capacity for interactive reads. Only the activity fan-out observes this
// extra stop. Token cleanup must run even after a stop or a timeout.
export class ActivityBudget {
  readonly deadline: AbortSignal;
  constructor(signal: AbortSignal) {
    this.deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
  }
  private readonly reserved = new Set<string>();
  private readonly stopped = new Map<string, number>();
  blocked(key: string) {
    return this.deadline.aborted || this.stopped.has(key) || this.reserved.has(key);
  }
  async requireCapacity(key: string) {
    if (this.blocked(key)) throw new Paused();
    const [reserved] = await getDb().$queryRaw<unknown[]>`
      SELECT 1 FROM "RateLimit"
      WHERE key IN (${"github|reserve|" + key}, ${"github|graphql|" + key})
        AND "lastRequest" > extract(epoch FROM statement_timestamp())*1000`;
    // A stop from another request must not extend its deadline on cleanup.
    if (reserved) this.reserved.add(key);
    if (this.blocked(key)) throw new Paused();
  }
  observe(key: string, headers: Headers) {
    const remaining = headers.get("x-ratelimit-remaining");
    if (remaining === null || !/^\d+$/.test(remaining) || Number(remaining) > 20) return;
    const now = Date.now();
    const reset = Number(headers.get("x-ratelimit-reset")) * 1000;
    const until =
      Number.isSafeInteger(reset) && reset > now ? Math.min(reset, now + 3600000) : now + 60000;
    this.stopped.set(key, Math.max(until, this.stopped.get(key) ?? 0));
  }
  async save(key: string) {
    const until = this.stopped.get(key);
    if (!until) return;
    await getDb().$executeRaw`
 INSERT INTO "RateLimit" (id,key,count,"lastRequest")
 VALUES (gen_random_uuid(),${"github|reserve|" + key},1,${until})
 ON CONFLICT (key) DO UPDATE SET "lastRequest"=greatest("RateLimit"."lastRequest",excluded."lastRequest")`;
  }
}
