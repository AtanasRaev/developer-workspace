import "server-only";
import { Prisma } from "@/generated/prisma/client";

// Read the saved prices that intersect each contribution span.
export function pricedContributionsCte(workspaceId: string): Prisma.Sql {
  return Prisma.sql`
    priced_contributions AS (
      SELECT contribution.day, contribution."projectId", segment.currency,
             EXTRACT(EPOCH FROM LEAST(segment."endsAt", contribution.after_last_instant)
                              - GREATEST(segment."startsAt", contribution.first_instant))::integer
               AS seconds,
             segment."rateAmount" * 10000 AS rate_units
      FROM contributions contribution
      CROSS JOIN LATERAL (
        SELECT price."startsAt", price."endsAt", price."rateAmount", price.currency
        FROM "TimeEntryPriceSegment" price
        WHERE price."workspaceId" = ${workspaceId}::uuid
          AND price."entryId" = contribution.id
          AND price."startsAt" >= contribution.first_instant
          AND price."startsAt" < contribution.after_last_instant
        UNION ALL
        -- Only one earlier segment can cross the start of this span.
        SELECT earlier."startsAt", earlier."endsAt", earlier."rateAmount", earlier.currency
        FROM (
          SELECT price."startsAt", price."endsAt", price."rateAmount", price.currency
          FROM "TimeEntryPriceSegment" price
          WHERE price."workspaceId" = ${workspaceId}::uuid
            AND price."entryId" = contribution.id
            AND price."startsAt" < contribution.first_instant
          ORDER BY price."startsAt" DESC
          LIMIT 1
        ) earlier
        WHERE earlier."endsAt" > contribution.first_instant
      ) segment
      WHERE contribution.billable IS TRUE
    )
  `;
}

// Use the Time summary's bounded contributions and project page in the same snapshot.
export function earningsSummaryCtes(workspaceId: string, selectedDay: number): Prisma.Sql {
  return Prisma.sql`
    ${pricedContributionsCte(workspaceId)},
    earnings_totals AS (
      SELECT page."projectId", price.currency, SUM(price.seconds)::integer AS "weekSeconds",
             COALESCE(SUM(price.seconds) FILTER (WHERE price.day = ${selectedDay}::integer), 0)::integer
               AS "daySeconds",
             trunc(SUM(price.seconds * price.rate_units))::text AS "weekRateUnitsSeconds",
             trunc(SUM(price.seconds * price.rate_units) FILTER (WHERE price.day = ${selectedDay}::integer))::text
               AS "dayRateUnitsSeconds"
      FROM priced_contributions price
      LEFT JOIN project_page page ON page."projectId" = price."projectId"
      GROUP BY GROUPING SETS ((price.currency), (page."projectId", price.currency))
      -- The workspace group includes every row. The project groups include only this page.
      HAVING GROUPING(page."projectId") = 1 OR page."projectId" IS NOT NULL
    )
  `;
}
