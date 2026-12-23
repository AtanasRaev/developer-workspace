import "server-only";
import { getDb } from "@/lib/db";
import { request, readJson, retryAfterDeadline } from "./provider";

export class Paused extends Error {}
export class ProviderLimit extends Error {
  constructor(readonly status: number) {
    super();
  }
}

// lastRequest is the deadline. Count consecutive limits without a usable
// deadline. Ignore old history after an hour without a pause.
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
    INSERT INTO "RateLimit" AS prior (id, key, count, "lastRequest")
    VALUES (gen_random_uuid(), ${key}, ${fallback ? 1 : 0},
      (extract(epoch FROM statement_timestamp()) * 1000)::bigint + ${delay})
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN excluded.count = 1 AND prior."lastRequest" >= excluded."lastRequest" - 3660000
        THEN least(prior.count + 1, 7) ELSE excluded.count END,
      "lastRequest" = greatest(prior."lastRequest", excluded."lastRequest" +
        CASE WHEN excluded.count = 1 AND prior."lastRequest" >= excluded."lastRequest" - 3660000
          THEN least(3600000, 60000 << least(prior.count, 6)) - 60000 ELSE 0 END)`;
}

export function limitedRequest(key: string, beforeData?: () => Promise<void>) {
  return async (...args: Parameters<typeof request>) => {
    // The data gate includes the pause in its authorization statement.
    if (beforeData) await beforeData();
    else if (args[3] !== "DELETE") {
      const [paused] = await getDb().$queryRaw<unknown[]>`
        SELECT 1 FROM "RateLimit" WHERE key = ${key}
          AND "lastRequest" > extract(epoch FROM statement_timestamp()) * 1000`;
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
