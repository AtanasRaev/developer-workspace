import "server-only";
import { getDb } from "@/lib/db";
import { request, readJson, retryAfterDeadline } from "./provider";

export class Paused extends Error {}
export class ProviderLimit extends Error {
  constructor(readonly status: number) {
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

export function limitedRequest(key: string, beforeData?: () => Promise<void>) {
  return async (...args: Parameters<typeof request>) => {
    // The data gate includes the pause in its authorization statement.
    if (beforeData) await beforeData();
    else if (args[3] !== "DELETE") {
      const [paused] = await getDb().$queryRaw<unknown[]>`
        SELECT 1 FROM "GitHubPause" WHERE key = ${key} AND deadline > statement_timestamp()`;
      if (paused) throw new Paused();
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
