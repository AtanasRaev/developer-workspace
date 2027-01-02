import "server-only";
import { projectObject } from "@/modules/projects/display";
import type { WorkHistory, ProjectCurrency, SearchWorkHistoryInput } from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { workAccess, type WorkScope } from "./work-read";
import { foldCase, type CursorKey } from "@/lib/search";

type Prices = { currency: ProjectCurrency | null; units: string; seconds: number }[] | null;
export type HistoryResult = {
  items:
    | {
        id: string;
        session: boolean;
        workspaceId: string;
        name: string;
        owner: boolean;
        startedAt: string;
        endedAt: string;
        workedSeconds: number;
        inRangeSeconds: number;
        intervalCount: number;
        billable: boolean | null;
        mixedBilling: boolean;
        prices: Prices;
        project: WorkHistory["items"][number]["project"];
        taskId: string | null;
        title: string;
        taskArchived: boolean;
        description: string | null;
      }[]
    | null;
  rows: number;
  seconds: number;
  billableSeconds: number;
  nonBillableSeconds: number;
  undecidedSeconds: number;
  prices: Prices;
  days: { instant: string; rows: number; inRangeSeconds: number }[] | null;
};

const { sql, empty } = Prisma;

// Search only details visible to the caller. A separate Team entry has Owner notes.
function details({ q, taskId }: SearchWorkHistoryInput) {
  if (!q && !taskId) return empty;
  const task = sql`coalesce(s."taskId", e."taskId")`;
  const needle = q && foldCase(sql`${q}`);
  return sql`AND (a.owner OR s.id IS NOT NULL)
    ${taskId ? sql`AND ${task} = ${taskId}::uuid` : empty}
    ${
      needle
        ? sql`AND (strpos(${foldCase(sql`coalesce(s.description,e.description)`)}, ${needle}) > 0
      OR (e."workspaceId",e."projectId",${task}) IN (SELECT t."workspaceId",t."projectId",t.id FROM "Task" t JOIN memberships m ON m.id=t."workspaceId" WHERE strpos(${foldCase(sql`t.title`)}, ${needle}) > 0))`
        : empty
    }`;
}

// Sum saved rate units before conversion to minor currency units.
function prices(entries: Prisma.Sql, seconds: Prisma.Sql, condition: Prisma.Sql) {
  return sql`(SELECT json_agg(amount ORDER BY currency::text) FROM (
    SELECT p.currency, trunc(sum(p."rateAmount" * 10000 * ${seconds}))::text AS units,
      sum(${seconds}) AS seconds
    FROM ${entries}
    JOIN "TimeEntryPriceSegment" p ON p."workspaceId" = e."workspaceId" AND p."entryId" = e.id
    WHERE e.billable IS TRUE ${condition}
    GROUP BY p.currency
  ) amount)`;
}

function dayGroups(timeZone: string) {
  const zone = /^[+-]/.test(timeZone) ? sql`${timeZone}::interval` : sql`${timeZone}::text`;
  return sql`(SELECT json_agg(d ORDER BY instant DESC) FROM (
    SELECT min("endedAt") AS instant, count(*) AS rows, sum("inRangeSeconds") AS "inRangeSeconds"
    FROM matched GROUP BY ("endedAt" AT TIME ZONE ${zone})::date
  ) d)`;
}

export function workHistorySql(
  scope: WorkScope,
  query: SearchWorkHistoryInput,
  range: { start: Date; end: Date; timeZone: string },
  includeDays: boolean,
  after?: CursorKey,
) {
  const start = sql`to_timestamp(${range.start.getTime() / 1000}::double precision)`;
  const end = sql`to_timestamp(${range.end.getTime() / 1000}::double precision)`;
  const user = sql`${scope.principal.userId}::uuid`;
  const overlaps = sql`${start} < ${end} AND e."startsAt" < ${end} AND e."endsAt" > ${start}`;
  const clipped = sql`extract(epoch FROM least(e."endsAt", ${end}) - greatest(e."startsAt", ${start}))`;
  const { billable, missingRate, projectId } = query;
  const order = sql`"endedAt" DESC, id DESC, session DESC`;
  const rowPrices = prices(
    sql`(
    SELECT e.id, e."workspaceId", e.billable FROM "TimeEntry" e WHERE h.session AND e."workspaceId" = h."workspaceId"
      AND e."projectId" = h."projectId" AND e."completedSessionId" = h.id
    UNION ALL
    SELECT e.id, e."workspaceId", e.billable FROM "TimeEntry" e WHERE NOT h.session AND e."workspaceId" = h."workspaceId" AND e.id = h.id
  ) e`,
    sql`extract(epoch FROM p."endsAt" - p."startsAt")`,
    empty,
  );
  const totalPrices = prices(
    sql`visible e JOIN matched m ON m.id=e.key AND m.session=e.session AND m."workspaceId"=e."workspaceId"`,
    sql`extract(epoch FROM least(p."endsAt", ${end}) - greatest(p."startsAt", ${start}))`,
    sql`AND e.clipped IS NOT NULL AND p."startsAt" < ${end} AND p."endsAt" > ${start}`,
  );

  return sql`
    WITH ${workAccess(scope)}, visible AS (
      SELECT e.id, e."workspaceId", e."projectId", e."startsAt", e."endsAt",
        coalesce(e."completedSessionId",e.id) AS key, e."completedSessionId" IS NOT NULL AS session,
        a.owner, CASE WHEN a.owner THEN e.billable END AS billable,
        CASE WHEN ${overlaps} THEN ${clipped}::float8 END AS clipped
      FROM memberships a JOIN "TimeEntry" e ON e."workspaceId"=a.id
      LEFT JOIN "CompletedTimerSession" s ON s."workspaceId"=e."workspaceId"
        AND s."projectId"=e."projectId" AND s.id=e."completedSessionId"
      LEFT JOIN "ProjectTimerRequest" r ON NOT a.owner AND r."workspaceId"=s."workspaceId"
        AND r."requestKey"=s."startRequestKey" AND r."timerUserId"=${user}
      WHERE (a.owner OR (a.team AND e."timerUserId"=${user}
        AND (e."completedSessionId" IS NULL OR r."requestKey" IS NOT NULL)))
        ${projectId ? sql`AND e."projectId"=${projectId}::uuid` : empty}
        ${billable !== undefined || missingRate ? sql`AND a.owner` : empty}
        AND (e."completedSessionId" IS NOT NULL OR (${overlaps}))
        ${details(query)}
    ), matched AS (
      -- A correction can move any interval past the original stop. Keep the whole
      -- session and test overlap on work intervals, including gaps between them.
      SELECT session, key AS id, "workspaceId", "projectId", owner,
        min("startsAt") AS "startedAt", max("endsAt") AS "endedAt",
        extract(epoch FROM sum("endsAt" - "startsAt")) AS "workedSeconds",
        sum(clipped) AS "inRangeSeconds", count(*) AS "intervalCount",
        CASE WHEN bool_and(billable IS TRUE) THEN true WHEN bool_and(billable IS FALSE) THEN false END AS billable,
        NOT (bool_and(billable IS TRUE) OR bool_and(billable IS FALSE) OR bool_and(billable IS NULL)) AS "mixedBilling",
        sum(clipped) FILTER (WHERE billable IS TRUE) AS yes,
        sum(clipped) FILTER (WHERE billable IS FALSE) AS no,
        sum(clipped) FILTER (WHERE owner AND billable IS NULL) AS undecided
      FROM visible
      GROUP BY key, session, "workspaceId", "projectId", owner
      HAVING count(clipped)>0
        ${billable !== undefined ? sql`AND bool_and(billable IS NOT DISTINCT FROM ${billable})` : empty}
        ${
          missingRate
            ? sql`AND bool_or(billable IS TRUE AND ("workspaceId",id) IN (
          SELECT "workspaceId","entryId" FROM "TimeEntryPriceSegment" WHERE currency IS NULL))`
            : empty
        }
    ), page AS (
      SELECT * FROM matched
      ${after ? sql`WHERE ("endedAt", id, session) < (${after.instant}::timestamptz, ${after.id}::uuid, ${after.flag})` : empty}
      ORDER BY ${order} LIMIT 51
    ), items AS MATERIALIZED (
      SELECT h.id,h.session,h."workspaceId",a.name,h.owner,h."startedAt",h."endedAt",
        h."workedSeconds",h."inRangeSeconds",h."intervalCount",${projectObject(sql`pr`, true)} AS project,
        coalesce(s.description,e.description) AS description, t.id AS "taskId",
        t.title, t."archivedAt" IS NOT NULL AS "taskArchived",
        CASE WHEN h.owner THEN jsonb_build_object('billable',h.billable,'mixedBilling',h."mixedBilling",
          'prices',${rowPrices}) ELSE '{}'::jsonb END AS finance
      FROM page h JOIN memberships a ON a.id=h."workspaceId"
      JOIN "Project" pr ON pr."workspaceId"=h."workspaceId" AND pr.id=h."projectId"
      LEFT JOIN "CompletedTimerSession" s ON h.session AND s."workspaceId"=h."workspaceId" AND s.id=h.id
      LEFT JOIN "TimeEntry" e ON h.owner AND NOT h.session AND e."workspaceId"=h."workspaceId" AND e.id=h.id
      LEFT JOIN "Task" t ON t."workspaceId"=h."workspaceId" AND t.id=coalesce(s."taskId",e."taskId")
    )
    SELECT (SELECT json_agg((to_jsonb(items)-'finance') || finance ORDER BY ${order}) FROM items) AS items
      ${
        includeDays || !after
          ? sql`, count(*)::int AS rows, coalesce(sum("inRangeSeconds"),0)::float8 AS seconds,
        coalesce(sum(yes),0)::float8 AS "billableSeconds", coalesce(sum(no),0)::float8 AS "nonBillableSeconds",
        coalesce(sum(undecided),0)::float8 AS "undecidedSeconds", ${totalPrices} AS prices
        ${includeDays ? sql`, ${dayGroups(range.timeZone)} AS days` : empty}
        FROM matched`
          : empty
      }
    HAVING EXISTS (SELECT FROM caller)
  `;
}
