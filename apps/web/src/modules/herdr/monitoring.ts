import "server-only";
import {
  type HerdrMonitoring,
  type HerdrMonitoringQuery,
  type HerdrMonitoringSummary,
  herdrMonitoringHistoryLimit as historyLimit,
  herdrMonitoringLinkLimit,
} from "@devws/contracts/herdr-monitoring";
import { HERDR_MAX_BATCH as agentLimit } from "@devws/contracts/herdr-values";
import type { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import {
  requirePersonalWorkspaceOwner,
  type Principal,
  type WorkspaceAccess,
} from "@/modules/workspaces/authorization";
import {
  groupDeviceRows,
  readInitialHerdrAlerts,
  readRecentHerdrRows,
  readings,
  summarizeRecentHerdrActivity,
} from "./activity";
import { listAssociations } from "./associations";

type Device = HerdrMonitoring["devices"][number];

async function listDeviceRows(
  db: Prisma.TransactionClient,
  { workspaceId, userId }: WorkspaceAccess,
  checkedAt: Date,
  { deviceId, deviceLimit }: HerdrMonitoringQuery,
) {
  return db.$queryRaw<
    {
      id: string;
      streamId: string | null;
      lastHeartbeatAt: Date | null;
      freshness: Device["freshness"];
      coverage: Device["coverage"];
    }[]
  >`
    SELECT d.id, d."streamId", d."freshAt" AS "lastHeartbeatAt",
      CASE
        WHEN d."revokedAt" IS NOT NULL THEN 'revoked'
        WHEN d."freshAt" > ${checkedAt}::timestamptz - interval '90 seconds' THEN 'online'
        ELSE 'offline'
      END AS freshness,
      CASE
        WHEN NOT EXISTS (
          SELECT FROM "HerdrSubmission" b
          WHERE b."workspaceId" = d."workspaceId" AND b."deviceId" = d.id
              AND b."streamId" = d."streamId" AND b.sequence = 0 AND b.kind = 'baseline'
        ) THEN 'awaitingBaseline'
        WHEN d."revokedAt" IS NOT NULL OR d."needsBaseline"
            OR d."freshAt" IS NULL OR d."freshAt" <= ${checkedAt}::timestamptz - interval '90 seconds'
            THEN 'stale'
        ELSE 'current'
      END AS coverage
    FROM "HerdrDevice" d
    WHERE d."workspaceId" = ${workspaceId}::uuid AND d."userId" = ${userId}::uuid
        AND (${deviceId ?? null}::uuid IS NULL OR d.id = ${deviceId ?? null}::uuid)
    ORDER BY d."createdAt" DESC, d.id
    LIMIT ${deviceLimit === undefined ? null : deviceLimit + 1}::int
  `;
}

function deviceStatus(device: Awaited<ReturnType<typeof listDeviceRows>>[number]) {
  return { ...device, lastHeartbeatAt: device.lastHeartbeatAt?.toISOString() ?? null };
}

async function listDevices(
  db: Prisma.TransactionClient,
  { workspaceId }: WorkspaceAccess,
  checkedAt: Date,
  associations: Awaited<ReturnType<typeof listAssociations>>,
  query: HerdrMonitoringQuery,
  devices: Awaited<ReturnType<typeof listDeviceRows>>,
) {
  const { olderAlerts, newerAlerts, deviceLimit } = query;
  const cursor = olderAlerts ?? newerAlerts;
  const truncated = deviceLimit !== undefined && devices.length > deviceLimit;
  const historyFetchLimit = historyLimit + 1;

  const selected = devices.slice(0, deviceLimit);
  if (!selected.length) return { items: [], truncated };
  const deviceIds = selected.map(({ id }) => id).join(",");
  const liveDeviceIds = selected
    .filter(({ coverage, streamId }) => coverage === "current" && streamId !== null)
    .map(({ id }) => id)
    .join(",");
  const [currentRows, historyRows, recentRows, alerts] = await Promise.all([
    db.$queryRaw<{ deviceId: string; value: unknown }[]>`
      SELECT d.id AS "deviceId", a."latestReading" AS value
      FROM "HerdrDevice" d
      CROSS JOIN LATERAL (
        SELECT "latestReading", "agentSessionId"
        FROM "HerdrAgentState"
        WHERE "workspaceId" = d."workspaceId" AND "deviceId" = d.id
        ORDER BY "agentSessionId"
        LIMIT ${agentLimit + 1}
      ) a
      WHERE d."workspaceId" = ${workspaceId}::uuid AND d.id = ANY(string_to_array(${deviceIds}, ',')::uuid[])
      ORDER BY d.id, a."agentSessionId"
    `,
    db.$queryRaw<
      {
        deviceId: string;
        kind: string;
        streamId: string;
        receivedAt: Date;
        observations: unknown[];
        gapBeforeBaseline: boolean;
      }[]
    >`
      SELECT device.id AS "deviceId", activity.*
      FROM "HerdrDevice" device
      CROSS JOIN LATERAL (
        WITH streams AS (
          SELECT b."streamId", b."sentAt"
          FROM "HerdrSubmission" b
          WHERE b."workspaceId" = ${workspaceId}::uuid AND b."deviceId" = device.id
              AND b.kind = 'baseline'
          ORDER BY b."sentAt" DESC
          LIMIT ${historyFetchLimit}
        ), activity AS (
          SELECT s.kind, s."streamId", s.sequence, s."receivedAt", s.observations,
              s."gapBeforeBaseline", b."sentAt" AS "baselineAt"
          FROM streams b
          CROSS JOIN LATERAL (
            SELECT s.kind, s."streamId", s.sequence, s."receivedAt", s.observations, s."gapBeforeBaseline"
            FROM "HerdrSubmission" s
            WHERE s."workspaceId" = ${workspaceId}::uuid AND s."deviceId" = device.id
                AND s."streamId" = b."streamId" AND s.kind <> 'heartbeat'
            ORDER BY s.sequence DESC
            LIMIT ${historyFetchLimit}
          ) s
          ORDER BY b."sentAt" DESC, s.sequence DESC
          LIMIT ${historyFetchLimit}
        )
        SELECT a.kind, a."streamId", a."receivedAt", a.observations, a."baselineAt", a.sequence,
          a."gapBeforeBaseline" OR (a.kind = 'baseline' AND EXISTS (
            SELECT FROM "HerdrSubmission" previous
            WHERE previous."workspaceId" = ${workspaceId}::uuid AND previous."deviceId" = device.id
                AND previous.kind = 'baseline' AND previous."sentAt" < a."baselineAt"
          )) AS "gapBeforeBaseline"
        FROM activity a
        ORDER BY a."baselineAt" DESC, a.sequence DESC
      ) activity
      WHERE device."workspaceId" = ${workspaceId}::uuid AND device.id = ANY(string_to_array(${deviceIds}, ',')::uuid[])
      ORDER BY device.id, activity."baselineAt" DESC, activity.sequence DESC
    `,
    readRecentHerdrRows(db, workspaceId, deviceIds, checkedAt),
    readInitialHerdrAlerts(db, workspaceId, liveDeviceIds, checkedAt),
  ]);
  const currentByDevice = groupDeviceRows(currentRows);
  const historyByDevice = groupDeviceRows(historyRows);
  const items = await Promise.all(
    selected.map(async (device): Promise<Device> => {
      const current =
        device.coverage === "awaitingBaseline" ? [] : (currentByDevice.get(device.id) ?? []);
      const history: Device["history"] = [];
      for (const row of historyByDevice.get(device.id) ?? []) {
        const marker = { streamId: row.streamId, receivedAt: row.receivedAt.toISOString() };
        if (row.kind === "baseline") history.push({ kind: "baseline", ...marker });
        for (const observation of readings(row.observations).reverse()) {
          history.push({ kind: "observation", streamId: row.streamId, ...observation });
        }
        if (row.kind === "gap" || row.gapBeforeBaseline) history.push({ kind: "gap", ...marker });
        if (history.length > historyLimit) break;
      }
      const recent = await summarizeRecentHerdrActivity(
        db,
        workspaceId,
        device.id,
        device.coverage === "current" ? device.streamId : null,
        checkedAt,
        associations,
        recentRows.get(device.id) ?? [],
        alerts.get(device.id) ?? [],
        cursor && cursor[0] === device.id && cursor[1] === device.streamId
          ? { cursor, newer: newerAlerts !== undefined }
          : undefined,
      );
      return {
        ...deviceStatus(device),
        ...recent,
        readings: readings(current.slice(0, agentLimit).map(({ value }) => value)),
        readingsTruncated: current.length > agentLimit,
        history: history.slice(0, historyLimit),
        historyTruncated: history.length > historyLimit,
      };
    }),
  );
  return { items, truncated };
}

// The page can identify a saved link even when its stream is outside the history window.
// Read only the latest retained observation for the exact saved identity.
async function savedLinkAgentTypes(
  db: Prisma.TransactionClient,
  { workspaceId, userId }: WorkspaceAccess,
  associations: Awaited<ReturnType<typeof listAssociations>>,
) {
  if (!associations.length) return {};
  const ids = associations.map(({ id }) => id).join(",");
  const rows = await db.$queryRaw<{ id: string; value: unknown }[]>`
    SELECT a.id, reading.value
    FROM "HerdrAssociation" a
    CROSS JOIN LATERAL (
      SELECT observation.value
      FROM "HerdrSubmission" s
      CROSS JOIN LATERAL jsonb_array_elements(s.observations) observation(value)
      WHERE s."workspaceId" = a."workspaceId" AND s."deviceId" = a."deviceId"
        AND s."streamId" = a."streamId"
        AND observation.value->>'agentSessionId' = a."agentSessionId"::text
      ORDER BY s.sequence DESC
      LIMIT 1
    ) reading
    WHERE a."workspaceId" = ${workspaceId}::uuid AND a."userId" = ${userId}::uuid
      AND a.id = ANY(string_to_array(${ids}, ',')::uuid[])
  `;
  return Object.fromEntries(
    rows.flatMap(({ id, value }) => {
      const [reading] = readings([value]);
      return reading ? [[id, reading.agentType]] : [];
    }),
  );
}

async function loadHerdrMonitoring(
  principal: Principal,
  requestedWorkspaceId: string,
  query: HerdrMonitoringQuery,
  includeLinkTypes: boolean,
) {
  return getDb().$transaction(
    async (db) => {
      const access = await requirePersonalWorkspaceOwner(principal, requestedWorkspaceId, db);
      const [clock] = await db.$queryRaw<
        { checkedAt: Date }[]
      >`SELECT statement_timestamp() AS "checkedAt"`;
      const checkedAt = clock!.checkedAt;
      const rows = await listDeviceRows(db, access, checkedAt, query);
      const selectedIds =
        query.deviceId || query.deviceLimit !== undefined
          ? rows.slice(0, query.deviceLimit).map(({ id }) => id)
          : undefined;
      const links = await listAssociations(
        db,
        access,
        selectedIds,
        query.deviceId ? herdrMonitoringLinkLimit + 1 : undefined,
      );
      const associations = query.deviceId ? links.slice(0, herdrMonitoringLinkLimit) : links;
      const devices = await listDevices(db, access, checkedAt, associations, query, rows);
      const data: HerdrMonitoring = {
        checkedAt: checkedAt.toISOString(),
        devices: devices.items,
        ...(query.deviceLimit === undefined ? {} : { devicesTruncated: devices.truncated }),
        associationsTruncated: links.length > associations.length,
        associations: associations.map(({ id, agent, target, label, archived }) => ({
          id,
          agent,
          target,
          label,
          archived,
        })),
      };
      const linkAgentTypes = includeLinkTypes
        ? await savedLinkAgentTypes(db, access, associations)
        : {};
      return { data, linkAgentTypes };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

export async function getHerdrMonitoring(
  principal: Principal,
  requestedWorkspaceId: string,
  query: HerdrMonitoringQuery = {},
) {
  return (await loadHerdrMonitoring(principal, requestedWorkspaceId, query, false)).data;
}

export function getHerdrMonitoringPageData(
  principal: Principal,
  requestedWorkspaceId: string,
  query: HerdrMonitoringQuery,
) {
  return loadHerdrMonitoring(principal, requestedWorkspaceId, query, true);
}

export async function getHerdrMonitoringSummary(
  principal: Principal,
  requestedWorkspaceId: string,
  deviceLimit: number,
): Promise<HerdrMonitoringSummary> {
  const db = getDb();
  return db.$transaction(
    async (tx) => {
      const access = await requirePersonalWorkspaceOwner(principal, requestedWorkspaceId, tx);
      const [clock] = await tx.$queryRaw<
        { checkedAt: Date }[]
      >`SELECT statement_timestamp() AS "checkedAt"`;
      const checkedAt = clock!.checkedAt;
      const rows = await listDeviceRows(tx, access, checkedAt, { deviceLimit });
      return {
        checkedAt: checkedAt.toISOString(),
        devices: rows.slice(0, deviceLimit).map(deviceStatus),
        devicesTruncated: rows.length > deviceLimit,
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
