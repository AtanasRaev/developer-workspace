import "server-only";
import type { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";

export async function limitRequestsPerMinute(
  key: string,
  maximum: number,
  db: Prisma.TransactionClient = getDb(),
) {
  const [row] = await db.$queryRaw<{ count: number }[]>`
    INSERT INTO "RateLimit" (id, key, count, "lastRequest")
    VALUES (gen_random_uuid(), ${key}, 1, (extract(epoch FROM statement_timestamp()) * 1000)::bigint)
    ON CONFLICT (key) DO UPDATE SET
      count = CASE
        WHEN "RateLimit"."lastRequest" / 60000 < excluded."lastRequest" / 60000 THEN 1
        ELSE least("RateLimit".count + 1, ${maximum + 1})
      END,
      "lastRequest" = greatest("RateLimit"."lastRequest", excluded."lastRequest")
    RETURNING count
  `;
  if (!row || row.count > maximum) throw new ApiError("RATE_LIMITED");
}
