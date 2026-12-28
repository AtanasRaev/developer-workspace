import "server-only";
import type { ProjectCurrency, SearchWorkHistoryInput } from "@devws/contracts";
import { Prisma } from "@/generated/prisma/client";

export type Boundary = { endedAt: Date; id: string; session: boolean };
type Prices = { currency: ProjectCurrency | null; units: string }[] | null;
export type HistoryResult = {
  items:
    | (Omit<Boundary, "endedAt"> & {
        startedAt: string;
        endedAt: string;
        workedSeconds: number;
        inRangeSeconds: number;
        intervalCount: number;
        billable: boolean | null;
        prices: Prices;
        projectId: string;
        name: string;
        archived: boolean;
        taskId: string | null;
        title: string;
        taskArchived: boolean;
        description: string | null;
      })[]
    | null;
  rows: number;
  seconds: number;
  prices: Prices;
};

const { sql, empty } = Prisma;

// Final sigma and medial sigma must match even when a search ends inside a word.
function foldCase(value: Prisma.Sql) {
  return sql`translate(lower(${value}::text COLLATE "und-x-icu"), 'ς', 'σ')`;
}

// Search the record that owns the text. A linked entry has neither field.
function details(alias: Prisma.Sql, query: SearchWorkHistoryInput, ws: Prisma.Sql) {
  const task = sql`${alias}."taskId"`;
  const needle = query.q && foldCase(sql`${query.q}`);
  const title =
    needle &&
    sql`${task} IN (
    SELECT id FROM "Task" t WHERE t."workspaceId" = ${ws}
      AND strpos(${foldCase(sql`t.title`)}, ${needle}) > 0
  )`;
  return sql`
    ${query.taskId ? sql`AND ${task} = ${query.taskId}::uuid` : empty}
    ${
      title
        ? sql`AND (${title} OR strpos(${foldCase(sql`${alias}.description`)}, ${needle}) > 0)`
        : empty
    }`;
}

// Group the unrounded rate units before conversion to minor currency units.
function prices(entries: Prisma.Sql, seconds: Prisma.Sql, condition: Prisma.Sql) {
  return sql`(SELECT json_agg(amount ORDER BY currency::text) FROM (
    SELECT p.currency, trunc(sum(p."rateAmount" * 10000 * ${seconds}))::text AS units
    FROM ${entries}
    JOIN "TimeEntryPriceSegment" p ON p."workspaceId" = e."workspaceId" AND p."entryId" = e.id
    WHERE e.billable IS TRUE ${condition}
    GROUP BY p.currency
  ) amount)`;
}

export function workHistorySql(
  workspaceId: string,
  member: string | null,
  query: SearchWorkHistoryInput,
  range: { start: Date; end: Date },
  after?: Boundary,
) {
  const ws = sql`${workspaceId}::uuid`;
  const start = sql`to_timestamp(${range.start.getTime() / 1000}::double precision)`;
  const end = sql`to_timestamp(${range.end.getTime() / 1000}::double precision)`;
  const scope = sql`e."workspaceId" = ${ws}
    ${query.projectId ? sql`AND e."projectId" = ${query.projectId}::uuid` : empty}
    ${member ? sql`AND e."timerUserId" = ${member}::uuid` : empty}`;
  const overlaps = sql`${start} < ${end} AND e."startsAt" < ${end} AND e."endsAt" > ${start}`;
  const clipped = sql`least(e."endsAt", ${end}) - greatest(e."startsAt", ${start})`;
  const checkSession = member || query.taskId || query.q;
  const sessions = checkSession
    ? sql`AND e."completedSessionId" IN (
    SELECT s.id FROM "CompletedTimerSession" s
    ${
      member
        ? sql`JOIN "ProjectTimerRequest" r ON r."workspaceId" = s."workspaceId"
      AND r."requestKey" = s."startRequestKey" AND r."timerUserId" = ${member}::uuid`
        : empty
    }
    WHERE s."workspaceId" = ${ws} ${details(sql`s`, query, ws)}
  )`
    : empty;
  // Only Owners can write details on legacy Team entries. Keep these notes
  // out of both the Member projection and the search predicates.
  const entryDetails = member
    ? query.q || query.taskId
      ? sql`AND false`
      : empty
    : details(sql`e`, query, ws);
  const missing = sql`e.billable IS TRUE AND e.id IN (
    SELECT "entryId" FROM "TimeEntryPriceSegment" WHERE "workspaceId" = ${ws} AND currency IS NULL
  )`;
  const { billable } = query;
  const order = sql`"endedAt" DESC, id DESC, session DESC`;
  const rowPrices = prices(
    sql`(
    SELECT e.id, e."workspaceId", e.billable FROM "TimeEntry" e WHERE h.session AND e."workspaceId" = ${ws}
      AND e."projectId" = h."projectId" AND e."completedSessionId" = h.id
    UNION ALL
    SELECT e.id, e."workspaceId", e.billable FROM "TimeEntry" e WHERE NOT h.session AND e."workspaceId" = ${ws} AND e.id = h.id
  ) e`,
    sql`extract(epoch FROM p."endsAt" - p."startsAt")`,
    empty,
  );
  // An unfiltered total needs no session join. Each overlapping entry belongs to one row.
  const filtered = query.q || query.taskId || query.missingRate || billable !== undefined;
  const totalPrices = prices(
    sql`"TimeEntry" e`,
    sql`extract(epoch FROM
    least(p."endsAt", ${end}) - greatest(p."startsAt", ${start}))`,
    sql`AND ${scope} AND ${overlaps} AND p."startsAt" < ${end} AND p."endsAt" > ${start}
      ${
        filtered
          ? sql`AND (coalesce(e."completedSessionId",e.id), e."completedSessionId" IS NOT NULL)
        IN (SELECT id, session FROM matched)`
          : empty
      }`,
  );

  return sql`
    WITH matched AS (
      -- A correction can move any interval past the original stop. Keep the whole
      -- session and test overlap on work intervals, including gaps between them.
      SELECT true AS session, e."completedSessionId" AS id, e."projectId",
        min(e."startsAt") AS "startedAt", max(e."endsAt") AS "endedAt",
        extract(epoch FROM sum(e."endsAt" - e."startsAt")) AS "workedSeconds",
        extract(epoch FROM sum(${clipped}) FILTER (WHERE ${overlaps})) AS "inRangeSeconds",
        count(*) AS "intervalCount"
        ${
          member
            ? empty
            : sql`, CASE WHEN bool_and(e.billable IS TRUE) THEN true
          WHEN bool_and(e.billable IS FALSE) THEN false END AS billable`
        }
      FROM "TimeEntry" e
      WHERE ${scope} AND e."completedSessionId" IS NOT NULL ${sessions}
      GROUP BY e."completedSessionId", e."projectId"
      HAVING bool_or(${overlaps})
        ${billable !== undefined ? sql`AND bool_and(e.billable IS NOT DISTINCT FROM ${billable})` : empty}
        ${query.missingRate ? sql`AND bool_or(${missing})` : empty}
      UNION ALL
      SELECT false, e.id, e."projectId", e."startsAt", e."endsAt",
        extract(epoch FROM e."endsAt" - e."startsAt"), extract(epoch FROM ${clipped}), 1
        ${member ? empty : sql`, e.billable`}
      FROM "TimeEntry" e
      WHERE ${scope} AND e."completedSessionId" IS NULL AND ${overlaps} ${entryDetails}
        ${billable !== undefined ? sql`AND e.billable = ${billable}` : empty}
        ${query.missingRate ? sql`AND ${missing}` : empty}
    ), page AS (
      SELECT * FROM matched
      ${after ? sql`WHERE ("endedAt", id, session) < (${after.endedAt}::timestamptz, ${after.id}::uuid, ${after.session})` : empty}
      ORDER BY ${order} LIMIT 51
    ), items AS (
      SELECT h.*, pr.name, pr."archivedAt" IS NOT NULL AS archived,
        coalesce(s.description,e.description) AS description, t.id AS "taskId",
        t.title, t."archivedAt" IS NOT NULL AS "taskArchived"
        ${member ? empty : sql`, ${rowPrices} AS prices`}
      FROM page h JOIN "Project" pr ON pr."workspaceId" = ${ws} AND pr.id = h."projectId"
      LEFT JOIN "CompletedTimerSession" s ON h.session AND s."workspaceId" = ${ws} AND s.id = h.id
      LEFT JOIN "TimeEntry" e ON ${!member} AND NOT h.session AND e."workspaceId" = ${ws} AND e.id = h.id
      LEFT JOIN "Task" t ON t."workspaceId" = ${ws} AND t.id = coalesce(s."taskId", e."taskId")
    )
    SELECT (SELECT json_agg(items ORDER BY ${order}) FROM items) AS items
      ${
        after
          ? empty
          : sql`, count(*)::int AS rows, coalesce(sum("inRangeSeconds"),0)::float8 AS seconds
        ${member ? empty : sql`, ${totalPrices} AS prices`} FROM matched`
      }
  `;
}
