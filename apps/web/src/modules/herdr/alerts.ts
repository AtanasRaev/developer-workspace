import "server-only";
import { projectObject } from "@/modules/projects/display";
import type { HerdrAlert, HerdrAlertsQuery } from "@devws/contracts/herdr-alerts";
import { Prisma } from "@/generated/prisma/client";
import { ApiError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import {
  personalOwnerFilter,
  requirePersonalWorkspaceOwner,
  type Principal,
  type WorkspaceAccess,
} from "@/modules/workspaces/authorization";

const cutoff = Prisma.sql`date_trunc('milliseconds',transaction_timestamp()) - interval '720 hours'`;
const pageSize = 50;
const defaults = { notifyAttention: true, notifyErrors: true, notifyFinished: false };

function withOwner<T>(
  principal: Principal,
  id: string,
  run: (db: Prisma.TransactionClient, access: WorkspaceAccess) => Promise<T>,
) {
  return getDb().$transaction(
    async (db) => run(db, await requirePersonalWorkspaceOwner(principal, id, db)),
    { isolationLevel: "RepeatableRead" },
  );
}

// Start with the small set of blocked sessions. A durable stream change
// can preserve the original receipt and position across several baselines.
// LIMIT 1 keeps the receipt lookup local to each blocked session.
function currentAlerts({ workspaceId, userId }: WorkspaceAccess) {
  return Prisma.sql`
    SELECT h.id
    FROM "HerdrAgentState" a
    JOIN "HerdrCoverage" c USING ("workspaceId","deviceId","periodSequence")
    JOIN "HerdrDevice" d ON d."workspaceId"=c."workspaceId" AND d.id=c."deviceId"
      AND d."streamId"=c."streamId" AND d."userId"=${userId}::uuid
    JOIN LATERAL (
      SELECT h.id FROM "HerdrAlert" h
      WHERE h."workspaceId"=a."workspaceId" AND h."deviceId"=a."deviceId"
        AND h."receiptId"=a."attentionReceiptId" AND h.position=a."attentionPosition"
        AND h."agentSessionId"::text=a."agentSessionId"
        AND h.kind='attention' AND h."resolvedAt" IS NULL AND h."receivedAt" >= ${cutoff}
      LIMIT 1
    ) h ON true
    WHERE a."workspaceId"=${workspaceId}::uuid AND a.status='blocked'
      AND d."revokedAt" IS NULL AND NOT d."needsBaseline" AND NOT c."needsRenewal"
      AND c."heartbeatReceivedAt" > transaction_timestamp() - interval '90 seconds'
  `;
}

type AlertRow = Omit<HerdrAlert, "receivedAt" | "observedAt" | "resolvedAt"> & {
  receivedAt: Date;
  observedAt: Date;
  resolvedAt: Date | null;
};

export function listAlerts(principal: Principal, id: string, query: HerdrAlertsQuery) {
  return withOwner(principal, id, rowsFor(query, "api"));
}

function rowsFor<Source extends "api" | "page">(query: HerdrAlertsQuery, source: Source) {
  type Row = Source extends "page" ? AlertRow & { durable: boolean } : AlertRow;
  return async (db: Prisma.TransactionClient, access: WorkspaceAccess) => {
    const { workspaceId, userId } = access;
    const { state, kind, deviceId, agentSessionId, profileId, from, to, cursor } = query;
    const rows = await db.$queryRaw<Row[]>`
      WITH live AS MATERIALIZED (${currentAlerts(access)}),
      classified AS (
        SELECT h.*, CASE WHEN h."resolvedAt" IS NOT NULL THEN 'resolved'
          WHEN h.id IN (SELECT id FROM live) THEN 'current' ELSE 'historical' END AS state
        FROM "HerdrAlert" h
        WHERE h."workspaceId"=${workspaceId}::uuid AND h."receivedAt" >= ${cutoff}
          ${cursor ? Prisma.sql`AND (h."receivedAt",h.id)<(${cursor[0]}::timestamptz,${cursor[1]}::bigint)` : Prisma.empty}
          ${kind ? Prisma.sql`AND h.kind=${kind}` : Prisma.empty}
          ${deviceId ? Prisma.sql`AND h."deviceId"=${deviceId}::uuid` : Prisma.empty}
          ${agentSessionId ? Prisma.sql`AND h."agentSessionId"=${agentSessionId}::uuid` : Prisma.empty}
      )
      SELECT h.id::text, h.kind,h.state,h."observedAt",h."receivedAt",h."resolvedAt",h."readAt" IS NOT NULL AS read,
        jsonb_build_object('id',d.id,'name',d.name,'revoked',d."revokedAt" IS NOT NULL) AS device,
        jsonb_build_object('session',h."agentSessionId",'type',h."agentType",'provider',h.provider) AS agent,
        CASE WHEN p.id IS NOT NULL THEN jsonb_build_object('id',p.id,'name',p.name) END AS profile,
        link.project
        ${source === "page" ? Prisma.sql`, s."agentSessionId" IS NOT NULL AS durable` : Prisma.empty}
      FROM classified h
      JOIN "HerdrDevice" d ON d."workspaceId"=h."workspaceId" AND d.id=h."deviceId" AND d."userId"=${userId}::uuid
      LEFT JOIN "HerdrAgentSession" s ON h."legacyStreamId" IS NULL AND s."workspaceId"=h."workspaceId"
        AND s."deviceId"=h."deviceId" AND s."agentSessionId"=h."agentSessionId"
      LEFT JOIN "HerdrAgentProfile" p ON p."workspaceId"=s."workspaceId" AND p.id=s."profileId"
        AND p."userId"=d."userId" AND (s."releasedAt" IS NULL OR h."observedAt" < s."releasedAt")
      LEFT JOIN LATERAL (
        SELECT ${projectObject(Prisma.sql`pr`)} AS project
        FROM "HerdrAssociation" l JOIN "Project" pr ON pr."workspaceId"=l."workspaceId" AND pr.id=l."projectId"
        WHERE l."workspaceId"=h."workspaceId" AND l."userId"=d."userId" AND l."deviceId"=h."deviceId"
          AND l."agentSessionId"=h."agentSessionId" AND l."streamId"=coalesce(s."firstStreamId",h."legacyStreamId")
        ORDER BY l."projectId" LIMIT 1
      ) link ON true
      WHERE (h.state='current' OR (h."receivedAt" >= coalesce(${from ?? null}::timestamptz,'-infinity')
        AND h."receivedAt" <= coalesce(${to ?? null}::timestamptz,'infinity')))
        ${source === "page" && agentSessionId ? Prisma.sql`AND s."agentSessionId" IS NOT NULL` : Prisma.empty}
        ${state ? Prisma.sql`AND h.state=${state}` : Prisma.empty}
        ${profileId ? Prisma.sql`AND p.id=${profileId}::uuid` : Prisma.empty}
      ORDER BY h."receivedAt" DESC,h.id DESC LIMIT ${pageSize + 1}
    `;
    const data = rows.slice(0, pageSize).map((row) => ({
      ...row,
      receivedAt: row.receivedAt.toISOString(),
      observedAt: row.observedAt.toISOString(),
      resolvedAt: row.resolvedAt?.toISOString() ?? null,
    }));
    const last = data.at(-1);
    return {
      data,
      pagination: {
        nextCursor: rows.length > pageSize && last ? last.receivedAt + "~" + last.id : null,
      },
    };
  };
}

export async function recentRunAlerts(
  db: Prisma.TransactionClient,
  { workspaceId }: WorkspaceAccess,
  { deviceId, agentSessionId }: { deviceId: string; agentSessionId: string },
  legacyStreamId: string | null,
) {
  const rows = await db.$queryRaw<Pick<AlertRow, "id" | "kind" | "observedAt">[]>`
    SELECT h.id::text, h.kind, h."observedAt" FROM "HerdrAlert" h
    WHERE h."workspaceId"=${workspaceId}::uuid AND h."deviceId"=${deviceId}::uuid
      AND h."agentSessionId"=${agentSessionId}::uuid AND h."receivedAt" >= ${cutoff}
      AND h."legacyStreamId" IS NOT DISTINCT FROM ${legacyStreamId}::uuid
    ORDER BY h."receivedAt" DESC, h.id DESC LIMIT 10
  `;
  return rows.map((row) => ({ ...row, observedAt: row.observedAt.toISOString() }));
}

export function alertSummary(principal: Principal, id: string) {
  return withOwner(principal, id, summaryFor);
}

async function summaryFor(db: Prisma.TransactionClient, access: WorkspaceAccess) {
  const { workspaceId, userId } = access;
  const [row] = await db.$queryRaw<{ unread: number; current: number; newestId: string | null }[]>`
      SELECT (SELECT count(*)::int FROM (
        SELECT FROM (VALUES (${userId}::uuid)) AS owner(id)
        LEFT JOIN "UserPreferences" u ON u."userId"=owner.id
        CROSS JOIN LATERAL (VALUES
          ('attention',coalesce(u."notifyAttention",${defaults.notifyAttention})),
          ('finished',coalesce(u."notifyFinished",${defaults.notifyFinished})),
          ('error',coalesce(u."notifyErrors",${defaults.notifyErrors}))
        ) k(kind,enabled)
        CROSS JOIN LATERAL (
          SELECT FROM "HerdrAlert" h WHERE h."workspaceId"=${workspaceId}::uuid
            AND h.kind=k.kind AND h."readAt" IS NULL AND h."receivedAt" >= ${cutoff}
          ORDER BY h."receivedAt" DESC LIMIT 101
        ) unread
        WHERE k.enabled LIMIT 101
      ) limited) AS unread,
      (SELECT count(*)::int FROM (${currentAlerts(access)}) live) AS current,
      (SELECT h.id::text FROM "HerdrAlert" h WHERE h."workspaceId"=${workspaceId}::uuid
        AND h."receivedAt" >= ${cutoff} ORDER BY h."receivedAt" DESC,h.id DESC LIMIT 1) AS "newestId"
    `;
  return { ...row!, unread: row!.unread > 100 ? ("more" as const) : row!.unread };
}

// Keep the read boundary and the visible rows in the same repeatable-read snapshot.
export function alertPage(principal: Principal, id: string, query: HerdrAlertsQuery) {
  return withOwner(principal, id, async (db, access) => {
    if (query.cursor) {
      const [at, cursorId] = query.cursor;
      const [match] = await db.$queryRaw<unknown[]>`
        SELECT 1 FROM "HerdrAlert" WHERE "workspaceId"=${access.workspaceId}::uuid
          AND id=${cursorId}::bigint AND "receivedAt"=${at}::timestamptz AND "receivedAt" >= ${cutoff}
      `;
      if (!match) return null;
    }
    const summary = await summaryFor(db, access);
    return { summary, ...(await rowsFor(query, "page")(db, access)) };
  });
}

export async function readAlerts(principal: Principal, id: string, through: string) {
  const db = getDb();
  const { workspaceId } = await requirePersonalWorkspaceOwner(principal, id, db);
  const rows = await db.$queryRaw<{ id: bigint }[]>`
    WITH boundary AS (
      SELECT id,"receivedAt" FROM "HerdrAlert"
      WHERE "workspaceId"=${workspaceId}::uuid AND id=${through}::bigint AND "receivedAt" >= ${cutoff}
    ), marked AS (
      UPDATE "HerdrAlert" h SET "readAt"=statement_timestamp() FROM boundary b
      WHERE h."workspaceId"=${workspaceId}::uuid AND h."readAt" IS NULL
        AND h."receivedAt" >= ${cutoff} AND (h."receivedAt",h.id)<=(b."receivedAt",b.id)
    ) SELECT id FROM boundary
  `;
  if (!rows.length) throw new ApiError("NOT_FOUND");
}

export async function alertTimeZone({ userId }: Principal) {
  const preferences = await getDb().userPreferences.findUnique({
    where: { userId },
    select: { timezone: true },
  });
  return preferences?.timezone ?? "UTC";
}

export async function alertPreferences(
  principal: Principal,
  changes?: { attention?: boolean; errors?: boolean; finished?: boolean },
) {
  const { userId } = principal;
  const db = getDb();
  const owner = await db.workspaceMember.findFirst({
    where: { userId, workspace: personalOwnerFilter(userId).workspace },
    select: { role: true },
  });
  if (!owner) throw new ApiError("WORKSPACE_NOT_FOUND");
  if (owner.role !== "OWNER") throw new ApiError("FORBIDDEN");
  const options = {
    where: { userId },
    select: { notifyAttention: true, notifyErrors: true, notifyFinished: true },
  };
  const row = changes
    ? await db.userPreferences.upsert({
        ...options,
        create: {
          userId,
          notifyAttention: changes.attention ?? defaults.notifyAttention,
          notifyErrors: changes.errors ?? defaults.notifyErrors,
          notifyFinished: changes.finished ?? defaults.notifyFinished,
        },
        update: {
          notifyAttention: changes.attention,
          notifyErrors: changes.errors,
          notifyFinished: changes.finished,
        },
      })
    : ((await db.userPreferences.findUnique(options)) ?? defaults);
  return { attention: row.notifyAttention, errors: row.notifyErrors, finished: row.notifyFinished };
}
