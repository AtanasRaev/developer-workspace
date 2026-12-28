import "server-only";
import type { FlatProjectDisplay } from "@devws/contracts";
import { projectColumns } from "@/modules/projects/display";
import { Prisma } from "@/generated/prisma/client";
import { earningsSummaryCtes, pricedContributionsCte } from "@/modules/finance/summary-query";
import type { EarningsCurrencyRow, EarningsQueryRow } from "@/modules/finance/summary-totals";

type InstantRanges = ReadonlyArray<{ start: Date; end: Date }>;
type DateSpans = ReadonlyArray<{ ranges: InstantRanges }>;

export interface SummaryQueryRow {
  totals: { day: number; seconds: number }[];
  earnings: EarningsQueryRow[];
  projectCursorValid: boolean;
  entryCursorValid: boolean;
  projects: (FlatProjectDisplay & {
    projectId: string;
    projectName: string;
    projectArchived: boolean;
    weekSeconds: number;
    daySeconds: number;
  })[];
  entries: (FlatProjectDisplay & {
    id: string;
    projectId: string;
    projectName: string;
    projectArchived: boolean;
    startsAt: string;
    endsAt: string;
    durationSeconds: number;
    contributionSeconds: number;
    billable: boolean | null;
    hasMissingRate: boolean;
  })[];
}

function timeContributionsCtes(workspaceId: string, periods: DateSpans, team = false): Prisma.Sql {
  const values = periods.flatMap(({ ranges }, day) =>
    ranges.map(({ start, end }) => {
      // Use epoch seconds so PostgreSQL accepts UTC bounds outside years 1 through 9999.
      return Prisma.sql`(
        ${day}::integer,
        to_timestamp(${start.getTime() / 1000}::double precision),
        to_timestamp(${end.getTime() / 1000}::double precision)
      )`;
    }),
  );

  const entries = team
    ? Prisma.sql`
        SELECT e."id", e."projectId", e."startsAt", e."endsAt", e.billable
        FROM "TimeEntry" e
        WHERE e."workspaceId" = ${workspaceId}::uuid
          AND e."endsAt" > span.first_instant
          AND e."startsAt" < span.after_last_instant
      `
    : Prisma.sql`
        SELECT e."id", e."projectId", e."startsAt", e."endsAt", e.billable
        FROM "TimeEntry" e
        WHERE e."workspaceId" = ${workspaceId}::uuid
          AND e."endsAt" > span.first_instant
          AND e."endsAt" <= span.after_last_instant
        UNION ALL
        -- Saved intervals do not overlap within a Personal workspace. Only the first later-ending
        -- entry can cross the end of this span, so this seek also handles very long entries.
        SELECT next_entry."id", next_entry."projectId", next_entry."startsAt", next_entry."endsAt",
               next_entry.billable
        FROM (
          SELECT e."id", e."projectId", e."startsAt", e."endsAt", e.billable
          FROM "TimeEntry" e
          WHERE e."workspaceId" = ${workspaceId}::uuid AND e."endsAt" > span.after_last_instant
          ORDER BY e."endsAt"
          LIMIT 1
        ) next_entry
        WHERE next_entry."startsAt" < span.after_last_instant
      `;

  return Prisma.sql`
    date_spans (day, first_instant, after_last_instant) AS (VALUES ${Prisma.join(values)}),
    contributions AS MATERIALIZED (
      SELECT span.day, entry."id", entry."projectId", entry."startsAt", entry."endsAt",
             entry.billable, span.first_instant, span.after_last_instant,
             EXTRACT(EPOCH FROM LEAST(entry."endsAt", span.after_last_instant)
                              - GREATEST(entry."startsAt", span.first_instant))::integer AS seconds
      FROM date_spans span
      CROSS JOIN LATERAL (${entries}) entry
    )
  `;
}

export function timeSummarySql(
  workspaceId: string,
  team: boolean,
  days: DateSpans,
  selectedDay: number,
  limit: number,
  projectCursorId: string | null,
  entryCursorId: string | null,
): Prisma.Sql {
  return Prisma.sql`
    WITH ${timeContributionsCtes(workspaceId, days, team)},
    daily_totals AS (
      SELECT day, SUM(seconds) AS seconds FROM contributions GROUP BY day
    ),
    project_totals AS (
      SELECT "projectId", SUM(seconds) AS "weekSeconds",
             COALESCE(SUM(seconds) FILTER (WHERE day = ${selectedDay}::integer), 0)
               AS "daySeconds"
      FROM contributions GROUP BY "projectId"
    ),
    project_page AS (
      SELECT totals.*, ${projectColumns(Prisma.sql`project`)},
             project."archivedAt" IS NOT NULL AS "projectArchived"
      FROM (
        SELECT * FROM project_totals
        WHERE ${projectCursorId}::uuid IS NULL OR "projectId" < ${projectCursorId}::uuid
        ORDER BY "projectId" DESC
        LIMIT ${limit + 1}
      ) totals
      JOIN "Project" project ON project."id" = totals."projectId"
                            AND project."workspaceId" = ${workspaceId}::uuid
    ),
    entries_for_day AS (
      SELECT "id", "projectId", "startsAt", "endsAt", billable,
             SUM(seconds)::integer AS "contributionSeconds"
      FROM contributions
      WHERE day = ${selectedDay}::integer
      GROUP BY "id", "projectId", "startsAt", "endsAt", billable
    ),
    entry_page AS (
      SELECT e."id", e."projectId", e."contributionSeconds", e."endsAt" AS page_end,
             e.billable, e.billable IS TRUE AND EXISTS (
               SELECT 1 FROM "TimeEntryPriceSegment" segment
               WHERE segment."workspaceId" = ${workspaceId}::uuid
                 AND segment."entryId" = e."id" AND segment.currency IS NULL
             ) AS "hasMissingRate",
             ${projectColumns(Prisma.sql`project`)}, project."archivedAt" IS NOT NULL AS "projectArchived",
             to_char(e."startsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "startsAt",
             to_char(e."endsAt" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "endsAt",
             EXTRACT(EPOCH FROM e."endsAt" - e."startsAt")::bigint AS "durationSeconds"
      FROM (
        SELECT * FROM entries_for_day
        WHERE ${entryCursorId}::uuid IS NULL OR ("endsAt", "id") < (
          SELECT "endsAt", "id" FROM entries_for_day WHERE "id" = ${entryCursorId}::uuid
        )
        ORDER BY "endsAt" DESC, "id" DESC
        LIMIT ${limit + 1}
      ) e
      JOIN "Project" project ON project."id" = e."projectId"
                            AND project."workspaceId" = ${workspaceId}::uuid
    ),
    ${earningsSummaryCtes(workspaceId, selectedDay)}
    SELECT
      COALESCE((SELECT jsonb_agg(daily_totals) FROM daily_totals), '[]'::jsonb) AS totals,
      COALESCE((SELECT jsonb_agg(earnings_totals ORDER BY currency)
                FROM earnings_totals), '[]'::jsonb) AS earnings,
      (${projectCursorId}::uuid IS NULL OR EXISTS (
        SELECT 1 FROM project_totals WHERE "projectId" = ${projectCursorId}::uuid
      )) AS "projectCursorValid",
      (${entryCursorId}::uuid IS NULL OR EXISTS (
        SELECT 1 FROM entries_for_day WHERE "id" = ${entryCursorId}::uuid
      )) AS "entryCursorValid",
      COALESCE((SELECT jsonb_agg(project_page ORDER BY "projectId" DESC)
                FROM project_page), '[]'::jsonb) AS projects,
      COALESCE((SELECT jsonb_agg(to_jsonb(entry_page) - 'page_end' ORDER BY page_end DESC, "id" DESC)
                FROM entry_page), '[]'::jsonb) AS entries
  `;
}

export interface MonthlyDashboardQueryRow {
  durationSeconds: number;
  earnings: EarningsCurrencyRow[];
}

export function monthlyDashboardSql(workspaceId: string, ranges: InstantRanges): Prisma.Sql {
  return Prisma.sql`
    WITH ${timeContributionsCtes(workspaceId, [{ ranges }])},
    ${pricedContributionsCte(workspaceId)},
    earnings_totals AS (
      SELECT currency, SUM(seconds)::integer AS seconds,
             trunc(SUM(seconds * rate_units))::text AS "rateUnitsSeconds"
      FROM priced_contributions GROUP BY currency
    )
    SELECT
      COALESCE((SELECT SUM(seconds)::integer FROM contributions), 0) AS "durationSeconds",
      COALESCE((SELECT jsonb_agg(earnings_totals ORDER BY currency)
                FROM earnings_totals), '[]'::jsonb) AS earnings
  `;
}
