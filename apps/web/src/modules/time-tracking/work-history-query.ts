import "server-only";
import { projectObject } from "@/modules/projects/display";
import type { WorkHistory, ProjectCurrency, SearchWorkHistoryInput } from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";
import { workAccess, type WorkScope } from "./work-read";
import { foldCase, type CursorKey } from "@/lib/search";

type Prices = { currency: ProjectCurrency | null; units: string; seconds?: number }[] | null;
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
function details(alias: Prisma.Sql, { q, taskId }: SearchWorkHistoryInput) {
  if (!q && !taskId) return empty;
  const task = sql`${alias}."taskId"`;
  const needle = q && foldCase(sql`${q}`);
  return sql`
    ${taskId ? sql`AND ${task} = ${taskId}::uuid` : empty}
    ${
      needle
        ? sql`AND (strpos(${foldCase(sql`${alias}.description`)}, ${needle}) > 0
      OR (${alias}."workspaceId",${alias}."projectId",${task}) IN (SELECT t."workspaceId",t."projectId",t.id FROM "Task" t JOIN memberships m ON m.id=t."workspaceId" WHERE strpos(${foldCase(sql`t.title`)}, ${needle}) > 0))`
        : empty
    }`;
}

// Sum saved rate units before conversion to minor currency units.
function prices(
  entries: Prisma.Sql,
  seconds: Prisma.Sql,
  condition: Prisma.Sql,
  includeSeconds = false,
) {
  return sql`(SELECT json_agg(amount ORDER BY currency::text) FROM (
    SELECT p.currency, trunc(sum(p."rateAmount" * 10000 * ${seconds}))::text AS units
      ${includeSeconds ? sql`, sum(${seconds}) FILTER (WHERE p.currency IS NULL) AS seconds` : empty}
    FROM ${entries}
    JOIN "TimeEntryPriceSegment" p ON p."workspaceId" = e."workspaceId" AND p."entryId" = e.id
    WHERE e.billable IS TRUE ${condition}
    GROUP BY p.currency
  ) amount)`;
}

// The account calendar supplies the thresholds. Keep later ends as instants
// because a session can continue beyond the last date in the range.
function dayGroups(starts: number[], end: Prisma.Sql) {
  return sql`(SELECT json_agg(d ORDER BY instant DESC) FROM (
    SELECT CASE WHEN "endedAt" >= ${end} THEN "endedAt"
      ELSE edges[width_bucket("endedAt", edges)] END AS instant,
      count(*) AS rows, sum("inRangeSeconds") AS "inRangeSeconds"
    FROM matched CROSS JOIN (
      SELECT ARRAY(SELECT to_timestamp(t) FROM unnest(${starts}::double precision[]) t) AS edges
    ) bounds GROUP BY instant
  ) d)`;
}

export function matchedWork(
  scope: WorkScope,
  query: SearchWorkHistoryInput,
  range: { start: Date; end: Date },
  { owner, members, billingTotals }: { owner: boolean; members: boolean; billingTotals: boolean },
) {
  const start = sql`to_timestamp(${range.start.getTime() / 1000}::double precision)`;
  const end = sql`to_timestamp(${range.end.getTime() / 1000}::double precision)`;
  const user = sql`${scope.principal.userId}::uuid`;
  const overlaps = sql`${start} < ${end} AND e."startsAt" < ${end} AND e."endsAt" > ${start}`;
  const clipped = sql`date_part('epoch', least(e."endsAt", ${end}) - greatest(e."startsAt", ${start}))`;
  const { billable, missingRate, projectId } = query;
  // The snapshot tells us which checks can be omitted. The statement still
  // requires a live Owner membership for every unrestricted entry.
  const checkRecorder = members && billable === undefined && !missingRate;
  const checkSession = checkRecorder || query.q || query.taskId;
  const missing = sql`e.billable IS TRUE AND (e."workspaceId",e.id) IN (
    SELECT "workspaceId","entryId" FROM "TimeEntryPriceSegment" WHERE currency IS NULL)`;
  // A scalar subquery checks a single Owner once, even with many intervals.
  const entryScope = checkRecorder
    ? sql`JOIN memberships a ON e."workspaceId"=a.id
      WHERE (a.owner OR (a.team AND e."timerUserId"=${user}))`
    : sql`WHERE e."workspaceId" ${scope.workspaceId ? sql`=` : sql`IN`} (SELECT id FROM memberships WHERE owner)`;

  const matched = sql`
    WITH ${workAccess(scope)}, visible AS NOT MATERIALIZED (
      SELECT e.*, ${checkRecorder ? sql`a.owner` : sql`true`} AS owner,
        CASE WHEN ${overlaps} THEN ${clipped} END AS clipped
      FROM "TimeEntry" e ${entryScope}
        ${projectId ? sql`AND e."projectId"=${projectId}::uuid` : empty}
    ), matched AS (
      -- A correction can move any interval past the original stop. Keep the whole
      -- session and test overlap on work intervals, including gaps between them.
      SELECT true AS session, e."completedSessionId" AS id, e."workspaceId", e."projectId", e.owner,
        min(e."startsAt") AS "startedAt", max(e."endsAt") AS "endedAt",
        date_part('epoch', sum(e."endsAt" - e."startsAt")) AS "workedSeconds",
        sum(e.clipped) AS "inRangeSeconds", count(*) AS "intervalCount"
        ${
          owner
            ? sql`, CASE WHEN bool_and(e.billable IS TRUE) THEN true
          WHEN bool_and(e.billable IS FALSE) THEN false END AS billable`
            : empty
        }
        ${
          billingTotals
            ? sql`,
          NOT (bool_and(e.billable IS TRUE) OR bool_and(e.billable IS FALSE) OR bool_and(e.billable IS NULL)) AS "mixedBilling",
          sum(e.clipped) FILTER (WHERE e.owner AND e.billable IS TRUE) AS yes,
          sum(e.clipped) FILTER (WHERE e.owner AND e.billable IS FALSE) AS no,
          sum(e.clipped) FILTER (WHERE e.owner AND e.billable IS NULL) AS undecided`
            : empty
        }
      FROM visible e
      ${
        checkSession
          ? sql`JOIN "CompletedTimerSession" s ON s."workspaceId"=e."workspaceId"
        AND s."projectId"=e."projectId" AND s.id=e."completedSessionId"`
          : empty
      }
      ${
        checkRecorder
          ? sql`LEFT JOIN "ProjectTimerRequest" r ON NOT e.owner AND r."workspaceId"=s."workspaceId"
        AND r."requestKey"=s."startRequestKey" AND r."timerUserId"=${user}`
          : empty
      }
      WHERE e."completedSessionId" IS NOT NULL
        ${checkRecorder ? sql`AND (e.owner OR r."requestKey" IS NOT NULL)` : empty}
        ${details(sql`s`, query)}
      GROUP BY e."completedSessionId", e."workspaceId", e."projectId", e.owner
      HAVING bool_or(${overlaps})
        ${billable !== undefined ? sql`AND bool_and(e.billable IS NOT DISTINCT FROM ${billable})` : empty}
        ${missingRate ? sql`AND bool_or(${missing})` : empty}
      UNION ALL
      SELECT false, e.id, e."workspaceId", e."projectId", e.owner, e."startsAt", e."endsAt",
        date_part('epoch', e."endsAt" - e."startsAt"), e.clipped, 1
        ${owner ? sql`, e.billable` : empty}
        ${
          billingTotals
            ? sql`, false,
          CASE WHEN e.owner AND e.billable IS TRUE THEN e.clipped END,
          CASE WHEN e.owner AND e.billable IS FALSE THEN e.clipped END,
          CASE WHEN e.owner AND e.billable IS NULL THEN e.clipped END`
            : empty
        }
      FROM visible e
      WHERE e."completedSessionId" IS NULL AND ${overlaps}
        ${query.q || query.taskId ? sql`AND e.owner ${details(sql`e`, query)}` : empty}
        ${billable !== undefined ? sql`AND e.billable = ${billable}` : empty}
        ${missingRate ? sql`AND ${missing}` : empty}
    )`;
  // Without a row filter, each overlapping Owner entry contributes exactly once.
  const filtered = query.q || query.taskId || missingRate || billable !== undefined;
  const matches = filtered
    ? sql`AND (coalesce(e."completedSessionId",e.id), e."completedSessionId" IS NOT NULL)
        IN (SELECT id, session FROM matched)`
    : empty;
  return { matched, start, end, overlaps, matches };
}

export function historyJoins(owner: boolean, across: boolean) {
  return sql`
      FROM page h ${across ? sql`JOIN memberships a ON a.id=h."workspaceId"` : empty}
      JOIN "Project" pr ON pr."workspaceId"=h."workspaceId" AND pr.id=h."projectId"
      LEFT JOIN "CompletedTimerSession" s ON h.session AND s."workspaceId"=h."workspaceId" AND s.id=h.id
      ${owner ? sql`LEFT JOIN "TimeEntry" e ON h.owner AND NOT h.session AND e."workspaceId"=h."workspaceId" AND e.id=h.id` : empty}
      LEFT JOIN "Task" t ON t."workspaceId"=h."workspaceId" AND t.id=${owner ? sql`coalesce(s."taskId",e."taskId")` : sql`s."taskId"`}`;
}

export function workHistorySql(
  scope: WorkScope,
  query: SearchWorkHistoryInput,
  range: { start: Date; end: Date },
  { dayStarts, owner, members }: { dayStarts?: number[]; owner: boolean; members: boolean },
  after?: CursorKey,
) {
  const billingTotals = !!dayStarts && owner;
  const { matched, start, end, overlaps, matches } = matchedWork(scope, query, range, {
    owner,
    members,
    billingTotals,
  });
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
    sql`visible e`,
    sql`extract(epoch FROM least(p."endsAt", ${end}) - greatest(p."startsAt", ${start}))`,
    sql`AND e.owner AND ${overlaps} AND p."startsAt" < ${end} AND p."endsAt" > ${start}
      ${matches}`,
    dayStarts !== undefined,
  );

  return sql`
    ${matched}, page AS (
      SELECT * FROM matched
      ${after ? sql`WHERE ("endedAt", id, session) < (${after.instant}::timestamptz, ${after.id}::uuid, ${after.flag})` : empty}
      ORDER BY ${order} LIMIT 51
    ), items AS MATERIALIZED (
      SELECT h.id,h.session,h."workspaceId",${dayStarts ? sql`a.name,` : empty}h.owner,h."startedAt",h."endedAt",
        h."workedSeconds",h."inRangeSeconds",h."intervalCount",${projectObject(sql`pr`, true)} AS project,
        ${owner ? sql`coalesce(s.description,e.description)` : sql`s.description`} AS description, t.id AS "taskId",
        t.title, t."archivedAt" IS NOT NULL AS "taskArchived",
        ${
          owner
            ? sql`CASE WHEN h.owner THEN jsonb_build_object('billable',h.billable,
          ${dayStarts ? sql`'mixedBilling',h."mixedBilling",` : empty}
          'prices',${rowPrices}) ELSE '{}'::jsonb END`
            : sql`'{}'::jsonb`
        } AS finance
      ${historyJoins(owner, !!dayStarts)}
    )
    SELECT (SELECT json_agg((to_jsonb(items)-'finance') || finance ORDER BY ${order}) FROM items) AS items
      ${
        dayStarts || !after
          ? sql`, count(*)::int AS rows, coalesce(sum("inRangeSeconds"),0)::float8 AS seconds
        ${
          billingTotals
            ? sql`, coalesce(sum(yes),0)::float8 AS "billableSeconds", coalesce(sum(no),0)::float8 AS "nonBillableSeconds",
        coalesce(sum(undecided),0)::float8 AS "undecidedSeconds"`
            : empty
        }
        ${owner ? sql`, ${totalPrices} AS prices` : empty}
        ${dayStarts ? sql`, ${dayGroups(dayStarts, end)} AS days` : empty}
        FROM matched`
          : empty
      }
    HAVING EXISTS (SELECT FROM caller)
  `;
}
