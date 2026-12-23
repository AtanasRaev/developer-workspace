import "server-only";
import { getDb } from "@/lib/db";
import { request, readJson, retryAfterDeadline } from "./provider";

// RateLimit.lastRequest is the end of the pause for this key. Keep the longest
// deadline if two requests encounter a limit at the same time.
async function pause(key: string, headers: Headers) {
  const now = Date.now();
  const reset = Number(headers.get("x-ratelimit-reset")) * 1000;
  const retry = retryAfterDeadline(headers.get("retry-after"), now);
  const until = Math.max(retry, Number.isSafeInteger(reset) ? reset : 0);
  const delay = Math.min(3600_000, until > now ? until - now : 60_000);
  await getDb().$executeRaw`
    INSERT INTO "RateLimit" (id, key, count, "lastRequest")
    VALUES (gen_random_uuid(), ${key}, 1, (extract(epoch FROM clock_timestamp()) * 1000)::bigint + ${delay})
    ON CONFLICT (key) DO UPDATE SET
      "lastRequest" = greatest("RateLimit"."lastRequest", excluded."lastRequest")`;
}

export function installationRequest(appId: string, installationId: number) {
  const key = `github|pause|${appId}|${installationId}`;
  return async (...args: Parameters<typeof request>) => {
    // Cleanup is the only permitted call during a pause.
    if (args[3] !== "DELETE") {
      const [paused] = await getDb().$queryRaw<unknown[]>`
        SELECT 1 FROM "RateLimit" WHERE key = ${key}
          AND "lastRequest" > extract(epoch FROM clock_timestamp()) * 1000`;
      if (paused) throw new Error("Installation rate limit");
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
    throw new Error("Installation rate limit");
  };
}
