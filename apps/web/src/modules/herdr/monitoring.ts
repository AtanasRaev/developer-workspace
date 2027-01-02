import "server-only";
import {
  type HerdrMonitoring,
  type HerdrMonitoringQuery,
  type HerdrMonitoringSummary,
  type HerdrProjectMonitoring,
  herdrDeviceListLimit,
  herdrMonitoringHistoryLimit as historyLimit,
  herdrMonitoringLinkLimit,
} from "@devws/contracts/herdr-monitoring";
import { HERDR_MAX_BATCH as agentLimit, HerdrSlotId } from "@devws/contracts/herdr-values";
import { Prisma } from "@/generated/prisma/client";
import { getDb } from "@/lib/db";
import {
  requirePersonalWorkspaceOwner,
  type Principal,
  type WorkspaceAccess,
} from "@/modules/workspaces/authorization";
import {
  alertCursorScope,
  groupDeviceRows,
  readInitialHerdrAlerts,
  readRecentHerdrRows,
  readings,
  summarizeRecentHerdrActivity,
} from "./activity";
import { recentRunAlerts } from "./alerts";
import { monitorProfiles } from "./profiles";
import { listAssociations } from "./associations";

type Device = HerdrMonitoring["devices"][number];

function hasSlot(value: unknown) {
  return (
    !!value &&
    typeof value === "object" &&
    "slotId" in value &&
    HerdrSlotId.safeParse(value.slotId).success
  );
}

type DeviceRow = {
  id: string;
  streamId: string | null;
  lastHeartbeatAt: Date | null;
  freshness: Device["freshness"];
  coverage: Device["coverage"];
};

function deviceColumns(checkedAt: Date) {
  return Prisma.sql`d.id, d."streamId", d."freshAt" AS "lastHeartbeatAt",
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
      END AS coverage`;
}

async function listDeviceRows(
  db: Prisma.TransactionClient,
  { workspaceId, userId }: WorkspaceAccess,
  checkedAt: Date,
  { deviceId, deviceLimit }: HerdrMonitoringQuery,
) {
  return db.$queryRaw<DeviceRow[]>`
    SELECT ${deviceColumns(checkedAt)}
    FROM "HerdrDevice" d
    WHERE d."workspaceId" = ${workspaceId}::uuid AND d."userId" = ${userId}::uuid
        AND (${deviceId ?? null}::uuid IS NULL OR d.id = ${deviceId ?? null}::uuid)
    ORDER BY d."createdAt" DESC, d.id
    LIMIT ${deviceLimit === undefined ? null : deviceLimit + 1}::int
  `;
}

function deviceStatus(device: DeviceRow) {
  return { ...device, lastHeartbeatAt: device.lastHeartbeatAt?.toISOString() ?? null };
}

async function listDevices(
  db: Prisma.TransactionClient,
  access: WorkspaceAccess,
  checkedAt: Date,
  associations: Awaited<ReturnType<typeof listAssociations>>,
  query: HerdrMonitoringQuery,
  devices: DeviceRow[],
) {
  const { workspaceId } = access;
  const { olderAlerts, newerAlerts, deviceLimit } = query;
  const cursor = olderAlerts ?? newerAlerts;
  const truncated = deviceLimit !== undefined && devices.length > deviceLimit;
  const historyFetchLimit = historyLimit + 1;

  const selected = devices.slice(0, deviceLimit);
  let restartedAlerts: string | undefined;
  if (!selected.length) return { items: [], truncated, restartedAlerts };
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
          SELECT b."streamId", b."sentAt", b."durableSessions"
          FROM "HerdrSubmission" b
          WHERE b."workspaceId" = ${workspaceId}::uuid AND b."deviceId" = device.id
              AND b.kind = 'baseline'
          ORDER BY b."sentAt" DESC
          LIMIT ${historyFetchLimit}
        ), activity AS (
          SELECT s.kind, s."streamId", s.sequence, s."receivedAt", s.observations,
              s."gapBeforeBaseline", b."durableSessions", b."sentAt" AS "baselineAt"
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
          a."gapBeforeBaseline" OR (a.kind = 'baseline' AND NOT a."durableSessions" AND EXISTS (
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
  // A legacy stream can reuse a durable UUID. Only enrich readings with slot proof.
  const runs = new Map<
    string,
    { deviceId: string; agentSessionId: string; rows: Device["readings"] }
  >();
  function displayReadings<T extends object>(deviceId: string, values: unknown[], fields: T) {
    return values.flatMap((value) =>
      readings([value]).map((reading) => {
        const row = { ...fields, ...reading };
        if (!query.profiles) return row;
        Object.assign(row, { profile: null, suggestion: null });
        if (hasSlot(value)) {
          const { agentSessionId } = reading;
          const key = deviceId + agentSessionId;
          const run = runs.get(key);
          if (run) run.rows.push(row);
          else runs.set(key, { deviceId, agentSessionId, rows: [row] });
        }
        return row;
      }),
    );
  }
  const items = await Promise.all(
    selected.map(async (device): Promise<Device> => {
      const current =
        device.coverage === "awaitingBaseline" ? [] : (currentByDevice.get(device.id) ?? []);
      const history: Device["history"] = [];
      for (const row of historyByDevice.get(device.id) ?? []) {
        const marker = { streamId: row.streamId, receivedAt: row.receivedAt.toISOString() };
        if (row.kind === "baseline") history.push({ kind: "baseline", ...marker });
        history.push(
          ...displayReadings(device.id, row.observations, {
            kind: "observation" as const,
            streamId: row.streamId,
          }).reverse(),
        );
        if (row.kind === "gap" || row.gapBeforeBaseline) history.push({ kind: "gap", ...marker });
        if (history.length > historyLimit) break;
      }
      const liveStream = device.coverage === "current" ? device.streamId : null;
      const scope =
        cursor && cursor[0] === device.id
          ? await alertCursorScope(db, workspaceId, liveStream, checkedAt, cursor)
          : undefined;
      const { restarted, ...recent } = await summarizeRecentHerdrActivity(
        db,
        workspaceId,
        device.id,
        liveStream,
        checkedAt,
        associations,
        recentRows.get(device.id) ?? [],
        alerts.get(device.id) ?? [],
        cursor && scope && scope !== "restart"
          ? { cursor, newer: newerAlerts !== undefined, durable: scope === "durable" }
          : undefined,
      );
      if ((scope === "restart" || restarted) && recent.attention.length)
        restartedAlerts = device.id;
      return {
        ...deviceStatus(device),
        ...recent,
        readings: displayReadings(
          device.id,
          current.slice(0, agentLimit).map(({ value }) => value),
          {},
        ),
        readingsTruncated: current.length > agentLimit,
        history: history.slice(0, historyLimit),
        historyTruncated: history.length > historyLimit,
      };
    }),
  );
  const keys = [...runs.values()].map(({ deviceId, agentSessionId }) => ({
    deviceId,
    agentSessionId,
  }));
  const profiles = await monitorProfiles(db, access, keys);
  for (const [key, { rows }] of runs) {
    const run = profiles.get(key);
    if (!run) continue;
    const { profile, releasedAt, suggestion, firstStreamId, assignmentRevision } = run;
    for (const row of rows)
      Object.assign(row, { profile, releasedAt, suggestion, firstStreamId, assignmentRevision });
  }
  return { items, truncated, restartedAlerts };
}

function displayAssociations(
  associations: Awaited<ReturnType<typeof listAssociations>>,
  profiles: boolean,
) {
  return associations.map(
    ({ id, agent, target, label, projectColor, projectIcon, archived, origin, firstStreamId }) => ({
      ...(profiles && firstStreamId ? { origin, firstStreamId } : {}),
      id,
      agent,
      target,
      label,
      projectColor,
      projectIcon,
      archived,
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
      const links = await listAssociations(db, access, {
        deviceIds: selectedIds,
        limit: query.deviceId ? herdrMonitoringLinkLimit + 1 : undefined,
        details: !!query.profiles,
      });
      const associations = query.deviceId ? links.slice(0, herdrMonitoringLinkLimit) : links;
      const devices = await listDevices(db, access, checkedAt, associations, query, rows);
      const data: HerdrMonitoring = {
        checkedAt: checkedAt.toISOString(),
        devices: devices.items,
        ...(query.deviceLimit === undefined ? {} : { devicesTruncated: devices.truncated }),
        associationsTruncated: links.length > associations.length,
        associations: displayAssociations(associations, !!query.profiles),
      };
      const linkAgentTypes = includeLinkTypes
        ? Object.fromEntries(
            associations.flatMap(({ id, agentType }) => (agentType ? [[id, agentType]] : [])),
          )
        : {};
      return { data, linkAgentTypes, restartedAlerts: devices.restartedAlerts };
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
  return loadHerdrMonitoring(principal, requestedWorkspaceId, { ...query, profiles: "true" }, true);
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

type ProjectReading = HerdrProjectMonitoring["devices"][number]["readings"][number];

async function projectDevices(
  db: Prisma.TransactionClient,
  { workspaceId, userId }: WorkspaceAccess,
  checkedAt: Date,
  projectId: string,
) {
  // Collapse multiple targets before either limit. A legacy reading can reuse
  // a durable session ID, so only a reading with a slot can join the run.
  const rows = await db.$queryRaw<
    (DeviceRow & {
      value: unknown;
      firstStreamId: string | null;
      assignmentRevision: number | null;
      releasedAt: Date | null;
      profile: ProjectReading["profile"];
    })[]
  >`
    WITH linked AS MATERIALIZED (
      SELECT DISTINCT "deviceId","agentSessionId","streamId" FROM "HerdrAssociation"
      WHERE "workspaceId"=${workspaceId}::uuid AND "userId"=${userId}::uuid AND "projectId"=${projectId}::uuid
    ), agents AS MATERIALIZED (
      SELECT l."deviceId", l."agentSessionId", a."latestReading" AS value,
        s."firstStreamId", s."assignmentRevision", s."releasedAt", s."profileId"
      FROM linked l
      JOIN "HerdrCoverage" c ON c."workspaceId"=${workspaceId}::uuid AND c."deviceId"=l."deviceId"
      JOIN "HerdrAgentState" a ON a."workspaceId"=c."workspaceId" AND a."deviceId"=l."deviceId"
        AND a."agentSessionId"=l."agentSessionId"::text
      LEFT JOIN "HerdrAgentSession" s ON a."latestReading" ? 'slotId'
        AND s."workspaceId"=c."workspaceId" AND s."deviceId"=l."deviceId" AND s."agentSessionId"=l."agentSessionId"
      WHERE l."streamId"=CASE WHEN a."latestReading" ? 'slotId' THEN s."firstStreamId" ELSE c."streamId" END
    ), devices AS (
      SELECT ${deviceColumns(checkedAt)}, d."createdAt"
      FROM "HerdrDevice" d
      WHERE d."workspaceId"=${workspaceId}::uuid AND d."userId"=${userId}::uuid
        AND d.id IN (SELECT "deviceId" FROM agents)
      ORDER BY d."createdAt" DESC, d.id LIMIT ${herdrDeviceListLimit + 1}
    )
    SELECT d.id, d."streamId", d."lastHeartbeatAt", d.freshness, d.coverage,
      a.value, a."firstStreamId", a."assignmentRevision", a."releasedAt",
      CASE WHEN p.id IS NOT NULL THEN jsonb_build_object('id',p.id,'name',p.name,'role',p.role) END AS profile
    FROM devices d
    CROSS JOIN LATERAL (
      SELECT * FROM agents WHERE "deviceId"=d.id ORDER BY "agentSessionId" LIMIT ${agentLimit + 1}
    ) a
    LEFT JOIN "HerdrAgentProfile" p ON p."workspaceId"=${workspaceId}::uuid AND p."userId"=${userId}::uuid AND p.id=a."profileId"
    ORDER BY d."createdAt" DESC, d.id, a."agentSessionId"
  `;
  const devices = new Map<string, HerdrProjectMonitoring["devices"][number]>();
  for (const { value, firstStreamId, assignmentRevision, releasedAt, profile, ...status } of rows) {
    let device = devices.get(status.id);
    if (!device) {
      device = { ...deviceStatus(status), readings: [], readingsTruncated: false };
      devices.set(status.id, device);
    }
    if (device.coverage === "awaitingBaseline") continue;
    if (device.readings.length === agentLimit) {
      device.readingsTruncated = true;
      continue;
    }
    for (const reading of readings([value]))
      device.readings.push({
        ...reading,
        profile,
        ...(firstStreamId && assignmentRevision !== null
          ? { firstStreamId, assignmentRevision, releasedAt: releasedAt?.toISOString() ?? null }
          : {}),
      });
  }
  return {
    devices: [...devices.values()].slice(0, herdrDeviceListLimit),
    devicesTruncated: devices.size > herdrDeviceListLimit,
  };
}

export function getHerdrProjectMonitoring(
  principal: Principal,
  requestedWorkspaceId: string,
  projectId: string,
): Promise<HerdrProjectMonitoring> {
  return getDb().$transaction(
    async (db) => {
      const access = await requirePersonalWorkspaceOwner(principal, requestedWorkspaceId, db);
      const [clock] = await db.$queryRaw<
        [{ checkedAt: Date }]
      >`SELECT statement_timestamp() AS "checkedAt"`;
      const { devices, devicesTruncated } = await projectDevices(
        db,
        access,
        clock.checkedAt,
        projectId,
      );
      const links = await listAssociations(db, access, {
        projectId,
        details: true,
        limit: herdrMonitoringLinkLimit + 1,
        sessions: devices.flatMap((device) =>
          device.readings.map(({ agentSessionId, firstStreamId }) => ({
            deviceId: device.id,
            agentSessionId,
            firstStreamId: firstStreamId ?? device.streamId!,
          })),
        ),
      });
      return {
        checkedAt: clock.checkedAt.toISOString(),
        devices,
        devicesTruncated,
        associations: displayAssociations(links.slice(0, herdrMonitoringLinkLimit), true),
        associationsTruncated: links.length > herdrMonitoringLinkLimit,
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}

// A run can outlive both lists on Live. Look up its last reading even after
// a replacement baseline removes it from HerdrAgentState.
export function getAgentDetails(
  principal: Principal,
  requested: string,
  deviceId: string,
  agentSessionId: string,
  durableOnly = false,
) {
  return getDb().$transaction(
    async (db) => {
      const access = await requirePersonalWorkspaceOwner(principal, requested, db);
      const { workspaceId, userId } = access;
      const checkedAt = new Date();
      const [device] = await listDeviceRows(db, access, checkedAt, { deviceId });
      if (!device) return null;
      const key = { deviceId, agentSessionId };
      const state = await db.herdrAgentState.findUnique({
        where: { workspaceId_deviceId_agentSessionId: { workspaceId, ...key } },
        select: { latestReading: true },
      });
      // A newer legacy stream can reuse the ID in a durable alert link.
      const current = durableOnly && !hasSlot(state?.latestReading) ? null : state;
      const [last] = current
        ? [{ value: current.latestReading, streamId: device.streamId }]
        : await db.$queryRaw<{ value: unknown; streamId: string }[]>`
        SELECT s."streamId", r.value
        FROM "HerdrSubmission" s
        CROSS JOIN LATERAL jsonb_array_elements(s.observations) WITH ORDINALITY r(value,pos)
        WHERE s."workspaceId"=${workspaceId}::uuid AND s."deviceId"=${deviceId}::uuid
          AND r.value->>'agentSessionId'=${agentSessionId}
          ${durableOnly ? Prisma.sql`AND r.value ? 'slotId'` : Prisma.empty}
        ORDER BY s."receivedAt" DESC, s."streamId", s.sequence DESC, r.pos DESC LIMIT 1
      `;
      const [observation] = readings([last?.value]);
      const run =
        !last || hasSlot(last.value)
          ? (await monitorProfiles(db, access, [key])).get(deviceId + agentSessionId)
          : undefined;
      if (durableOnly && !run) return null;
      const reading =
        observation ??
        (run && {
          agentSessionId,
          agentType: run.agentType,
          provider: run.provider,
          status: "unknown" as const,
          observedAt: null,
        });
      const streamId = run?.firstStreamId ?? last?.streamId;
      if (!reading || !streamId) return null;
      const alerts = await recentRunAlerts(db, access, key, run ? null : streamId);
      const links = await listAssociations(db, access, {
        details: true,
        sessions: [{ ...key, firstStreamId: streamId }],
      });
      const names = await db.herdrDevice.findMany({
        where: { workspaceId, userId },
        select: { id: true, name: true },
      });
      return {
        checkedAt: checkedAt.toISOString(),
        freshness: device.freshness,
        coverage: current && !run?.ended ? device.coverage : ("stale" as const),
        names: new Map(names.map((d) => [d.id, d.name])),
        reading,
        alerts,
        run,
        agent: { ...key, streamId },
        associations: links.map(
          ({
            id,
            agent,
            target,
            label,
            archived,
            projectColor,
            projectIcon,
            origin,
            firstStreamId,
          }) => ({
            id,
            agent,
            target,
            label,
            archived,
            projectColor,
            projectIcon,
            ...(firstStreamId ? { firstStreamId, origin } : {}),
          }),
        ),
      };
    },
    { isolationLevel: "RepeatableRead" },
  );
}
